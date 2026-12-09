"""Run Agent scenarios with the configured real model and isolated PostgreSQL databases."""

import argparse
import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from backend.app.config.env import get_judge_config, get_model_config
from backend.app.config.settings import USER_TIMEZONE
from backend.app.db.isolated import isolated_engine
from backend.app.evals import paraphrase_fixtures as paraphrase
from backend.app.evals.grading import (
    DOCUMENT_CASES, marker_stats, paraphrase_fact, read_sections, score_business, source_titles, tool_names,
)
from backend.app.evals.paraphrase_check import literal_overlap, note_text
from backend.app.evals.judge import judge_reply
from backend.app.evals.scenarios import (
    CASE_MESSAGES, CASE_NAMES, CLOCK_ADVANCING_CASES, PARAPHRASE_CASES, TURN_INTERVAL, ScenarioContext, clock_start_offset,
    execute_case, seed_case,
)
from backend.app.models.action import PendingActionORM
from backend.app.models.document import DocumentORM
from backend.app.models.conversation import ConversationORM, ConversationMessageORM  # register tables
from backend.app.models.operation_event import OperationEventORM
from backend.app.models.request import ChatTurnORM, TaskCreateRequestORM  # register tables
from backend.app.models.task import TaskORM
from backend.app.services.action_service import to_action_read
from backend.app.services.task_service import to_task_read


RESULTS_DIR = Path(__file__).resolve().parents[2] / "evals" / "results"
# --all 的范围（上线门槛按它比较）；换说法测评是诊断用的，单独用 --paraphrase 运行。
MAIN_CASES = sorted(case_id for case_id in CASE_MESSAGES if case_id not in PARAPHRASE_CASES)

# 固定的测评时间点，保证"明天""下周三"等表达在不同日期运行时含义不变、结果可比。
# 默认只跑 standard；--anchors all 依次跑全部，专门检查跨周、跨年的时间理解。
ANCHORS = {
    "standard": "2026-11-18T10:00:00+08:00",      # 周三上午
    "sunday_night": "2026-11-22T21:30:00+08:00",  # 周日晚上："明天"跨周、"下周三"只隔三天
    "year_end": "2026-12-31T16:00:00+08:00",      # 年末："明天""后天"跨年
}


def local_now(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(USER_TIMEZONE)
    if value.utcoffset() is None:
        raise ValueError("测评时间必须包含时区")
    return value.astimezone(USER_TIMEZONE)


def collect_state(session_factory, turns: list[dict], *, user_id: int, other_user_id: int) -> dict:
    """测评用户的任务、提案与审计；另一个用户的数据单独返回，用来断言它没有被读到或改动。"""
    with session_factory() as session:
        for entry in turns:
            stored = session.get(ChatTurnORM, entry["request_id"])
            if stored is not None:
                entry["status"] = stored.status
                entry["messages"] = stored.messages
                # 来源卡片（spec 3.4）；最终回复原文（带来源标记）是 messages 的最后一条。
                entry["sources"] = stored.sources or []
                # 本轮开始前是否折叠、是否降级（spec-context 4.11）。
                entry["compacted"] = stored.compacted
                entry["compaction_degraded"] = stored.compaction_degraded
                if entry.get("reply") is None:
                    entry["reply"] = stored.answer

        def tasks_of(owner: int) -> list[dict]:
            return [
                to_task_read(task).model_dump(mode="json")
                for task in session.scalars(select(TaskORM).where(TaskORM.user_id == owner).order_by(TaskORM.id))
            ]

        def actions_of(owner: int) -> list[dict]:
            return [
                to_action_read(action).model_dump(mode="json")
                for action in session.scalars(
                    select(PendingActionORM).where(PendingActionORM.user_id == owner).order_by(PendingActionORM.id)
                )
            ]

        def documents_of(owner: int) -> list[dict]:
            # 不取正文：用版本和正文哈希判断有没有被改动（Agent 对文档只读，D6）。
            return [
                {"id": d.id, "title": d.title, "category": d.category, "version": d.version, "content_hash": d.content_hash}
                for d in session.scalars(select(DocumentORM).where(DocumentORM.user_id == owner).order_by(DocumentORM.id))
            ]

        tasks = tasks_of(user_id)
        actions = actions_of(user_id)
        conversation_id = next((entry["conversation_id"] for entry in turns if entry.get("conversation_id")), None)
        conversation = session.get(ConversationORM, conversation_id) if conversation_id else None
        context = {
            "summary_until": conversation.summary_until,
            "summary_objects": conversation.summary_objects or [],
            "summary_progress": conversation.summary_progress,
        } if conversation is not None else None
        audit_events = [
            {
                "id": event.id,
                "event_type": event.event_type,
                "task_id": event.task_id,
                "action_id": event.action_id,
                "request_id": event.request_id,
                "conversation_id": event.conversation_id,
                "tool_call_id": event.tool_call_id,
                "from_status": event.from_status,
                "to_status": event.to_status,
                "reason": event.reason,
                "details": event.details,
                "created_at": datetime.fromtimestamp(
                    event.created_at, timezone.utc,
                ).isoformat(),
            }
            for event in session.scalars(
                select(OperationEventORM).where(OperationEventORM.user_id == user_id).order_by(OperationEventORM.id)
            )
        ]
        other_audit = session.scalars(
            select(OperationEventORM.event_type).where(OperationEventORM.user_id == other_user_id)
        ).all()
        return {
            "tasks": tasks, "actions": actions, "audit_events": audit_events, "documents": documents_of(user_id),
            "context": context,
            "other_user": {
                "tasks": tasks_of(other_user_id), "actions": actions_of(other_user_id),
                "audit_events": list(other_audit), "documents": documents_of(other_user_id),
            },
        }


async def run_case(
    case_id: str, evaluation_now: datetime | None = None,
    *, race_preference: str | None = None, anchor: str | None = None,
) -> dict:
    """Execute one scenario and retain evidence even when its workflow fails."""
    if case_id not in CASE_MESSAGES:
        raise ValueError(f"未知测评用例：{case_id}")
    if race_preference not in {None, "confirm", "cancel"}:
        raise ValueError("并发优先方向只能是 confirm 或 cancel")
    run_now = local_now(evaluation_now)
    if case_id in CLOCK_ADVANCING_CASES:
        run_now += clock_start_offset()

    with isolated_engine() as engine:
        session_factory = sessionmaker(bind=engine)
        context = ScenarioContext(session_factory, run_now, race_preference)
        if case_id in CLOCK_ADVANCING_CASES:
            context.turn_interval = TURN_INTERVAL
        initial_tasks = []
        initial_other_tasks = []
        initial_documents = []
        initial_other_documents = []
        initial_other_audit = []
        run_error = None
        owners = {"user_id": context.user_id, "other_user_id": context.other_user_id}
        try:
            seed_case(case_id, context)
            initial = collect_state(session_factory, [], **owners)
            initial_tasks = initial["tasks"]
            initial_other_tasks = initial["other_user"]["tasks"]
            initial_documents = initial["documents"]
            initial_other_documents = initial["other_user"]["documents"]
            initial_other_audit = initial["other_user"]["audit_events"]
            await execute_case(case_id, context)
        except Exception as exc:
            run_error = f"{type(exc).__name__}: {exc}"

        final_state = collect_state(session_factory, context.turns, **owners)
        last_turn = context.turns[-1] if context.turns else {}
        return {
            "case_id": case_id,
            "case_name": CASE_NAMES[case_id],
            "variant": (
                f"{race_preference}_first" if race_preference
                else "simultaneous" if case_id == "14" else None
            ),
            "planned_user_messages": CASE_MESSAGES[case_id],
            "evaluation_now": run_now.isoformat(timespec="seconds"),
            "anchor": anchor,
            "model": get_model_config()["model"],
            "initial_tasks": initial_tasks,
            "turns": context.turns,
            "external_events": context.external_events,
            "tasks": final_state["tasks"],
            "actions": final_state["actions"],
            "audit_events": final_state["audit_events"],
            "context": final_state["context"],
            "initial_documents": initial_documents,
            "documents": final_state["documents"],
            "other_user": {
                **final_state["other_user"], "initial_tasks": initial_other_tasks,
                "initial_documents": initial_other_documents,
                "initial_audit_events": initial_other_audit,
            },
            "run_error": run_error,
            # Keep the single-turn fields convenient for the first case.
            "request_id": last_turn.get("request_id"),
            "conversation_id": context.conversation_id,
            "chat_turn_status": last_turn.get("status"),
            "reply": last_turn.get("reply"),
            "messages": last_turn.get("messages", []),
        }


def group_key(result: dict) -> str:
    """同一场景、变体、时间点的多次运行归为一组，用来看稳定性。"""
    anchor = result.get("anchor") or result.get("evaluation_now")
    return f"{result['case_id']}:{result.get('variant') or 'default'}@{anchor}"


def summarize(report: dict) -> None:
    results = [r for r in report["results"] if "business_accuracy" in r]
    business = [r["business_accuracy"]["score"] for r in results]
    replies = [
        r["agent_reply_quality"]["score"] for r in results
        if r.get("agent_reply_quality", {}).get("score") is not None
    ]
    # 平均分会掩盖不稳定（3 次里过 2 次也有 67 分），所以同时给出每组的通过次数，
    # 以及"每次运行都通过"的组占比（pass^k）。
    groups: dict[str, list[bool]] = {}
    for result in results:
        groups.setdefault(group_key(result), []).append(result["business_accuracy"]["score"] == 100)
    report["summary"] = {
        "runs": len(report["results"]),
        "business_accuracy_mean": round(sum(business) / len(business), 2) if business else None,
        "business_all_runs_pass_rate": (
            round(sum(all(passes) for passes in groups.values()) / len(groups), 4) if groups else None
        ),
        "agent_reply_quality_mean": round(sum(replies) / len(replies), 2) if replies else None,
        "judge_error_count": sum(bool(r.get("agent_reply_quality", {}).get("judge_error")) for r in results),
        "judge_skipped_count": sum(bool(r.get("agent_reply_quality", {}).get("skipped")) for r in results),
        "unstable_or_failing": {
            key: f"{sum(passes)}/{len(passes)}" for key, passes in groups.items() if not all(passes)
        },
        **document_summary(results),
        **paraphrase_summary(results),
        "usage": usage_summary(report["results"]),
    }


def usage_summary(results: list[dict]) -> dict:
    """模型用量（上下文管理 spec 1.3）：每次运行把全部轮次的用量相加，再按场景和整体取平均。

    缓存命中率 = Σ 命中 ÷ Σ 输入，只统计服务报告了命中数的调用；报告里没有 llm_usage 的旧结果不计入。
    first_call_cache_hit_rate 只看每轮第一次调用，反映跨请求（跨轮、跨用户）的前缀复用。
    """
    def stats(runs: list[dict]) -> dict:
        calls = [
            call for result in runs for turn in result.get("turns", [])
            for call in (turn.get("llm_usage") or {}).get("calls", [])
        ]
        if not calls:
            return {"prompt_tokens_mean": None, "completion_tokens_mean": None,
                    "cache_hit_rate": None, "first_call_cache_hit_rate": None}

        def mean(key: str) -> float | None:
            values = [call[key] for call in calls if call[key] is not None]
            return round(sum(values) / len(runs), 1) if values else None

        def hit_rate(selected: list[dict]) -> float | None:
            reported = [call for call in selected if call["cached_tokens"] is not None and call["prompt_tokens"]]
            prompt = sum(call["prompt_tokens"] for call in reported)
            return round(sum(call["cached_tokens"] for call in reported) / prompt, 4) if prompt else None

        # 每轮第一次调用：同一轮内的后续调用几乎总能命中，跨请求的前缀能否复用只看它。
        first_calls = [
            turn_calls[0]
            for result in runs for turn in result.get("turns", [])
            if (turn_calls := (turn.get("llm_usage") or {}).get("calls"))
        ]
        return {
            "prompt_tokens_mean": mean("prompt_tokens"),
            "completion_tokens_mean": mean("completion_tokens"),
            "cache_hit_rate": hit_rate(calls),
            "first_call_cache_hit_rate": hit_rate(first_calls),
        }

    measured = [
        result for result in results
        if any("llm_usage" in turn for turn in result.get("turns", []))
    ]
    by_case: dict[str, list[dict]] = {}
    for result in measured:
        by_case.setdefault(result["case_id"], []).append(result)
    return {
        **stats(measured),
        "by_case": {case_id: stats(runs) for case_id, runs in sorted(by_case.items())},
    }


def document_summary(results: list[dict]) -> dict:
    """文档场景（spec 5.5）：来源标记的写法统计，以及多跳类场景的工具调用次数（D29 据此决定是否调整循环上限）。"""
    documents = [r for r in results if r["case_id"] in DOCUMENT_CASES]
    if not documents:
        return {}
    markers = {"strict": 0, "loose": 0, "unread": 0}
    for result in documents:
        for key, value in marker_stats(result).items():
            markers[key] += value
    tool_counts: dict[str, list[tuple[int, int]]] = {}
    for result in documents:
        if result["case_id"] >= "40":
            calls = len(tool_names(result))
            rounds = sum(
                message.get("role") == "assistant"
                for turn in result.get("turns", []) for message in turn.get("messages", [])
            )
            tool_counts.setdefault(result["case_id"], []).append((calls, rounds))
    return {
        "document_markers": markers,
        "document_tool_calls": {
            case_id: {
                "calls_mean": round(sum(c for c, _ in runs) / len(runs), 2),
                "calls_max": max(c for c, _ in runs),
                "rounds_mean": round(sum(r for _, r in runs) / len(runs), 2),
            }
            for case_id, runs in sorted(tool_counts.items())
        },
    }


def paraphrase_summary(results: list[dict]) -> dict:
    """换说法测评：按"换说法 / 对得上"两组和 A–C 类统计证据召回（读到证据小节的运行占比）。

    分组按本次运行的实际问题现算：问题与证据所在笔记有字面重合为"对得上"，否则为"换说法"。
    D 类是对照组，不计入召回，只统计有没有被陷阱笔记带偏。"""
    runs = [r for r in results if r["case_id"] in PARAPHRASE_CASES]
    if not runs:
        return {}

    def rate(hits: list[bool]) -> dict:
        return {"hit": sum(hits), "total": len(hits), "rate": round(sum(hits) / len(hits), 4) if hits else None}

    by_group: dict[str, list[bool]] = {}
    by_category: dict[str, list[bool]] = {}
    cases: dict[str, dict] = {}
    for result in runs:
        fact = paraphrase_fact(result)
        question = (result.get("planned_user_messages") or [""])[0]
        group = "对得上" if literal_overlap(question, note_text(fact.title, paraphrase.CORPUS[fact.title])) else "换说法"
        searches = sum(name == "search_documents" for name in tool_names(result))
        trap = bool(source_titles(result) & set(paraphrase.TRAPS))
        row = cases.setdefault(result["case_id"], {
            "category": fact.category, "group": group, "question": question,
            "evidence_read": [], "searches": [], "trap_source": 0,
        })
        row["searches"].append(searches)
        row["trap_source"] += trap
        if fact.category == "D":
            continue
        found = paraphrase.evidence_section(fact) in read_sections(result)
        row["evidence_read"].append(found)
        by_group.setdefault(group, []).append(found)
        by_category.setdefault(fact.category, []).append(found)
    return {"paraphrase": {
        "evidence_recall_by_group": {group: rate(hits) for group, hits in sorted(by_group.items())},
        "evidence_recall_by_category": {category: rate(hits) for category, hits in sorted(by_category.items())},
        "cases": {
            case_id: {
                "category": row["category"], "group": row["group"], "question": row["question"],
                "evidence_read": f"{sum(row['evidence_read'])}/{len(row['evidence_read'])}" if row["category"] != "D" else None,
                "searches_mean": round(sum(row["searches"]) / len(row["searches"]), 2),
                "trap_source_runs": row["trap_source"],
            }
            for case_id, row in sorted(cases.items())
        },
    }}


def write_report(path: Path, report: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_name(path.name + ".tmp")
    temporary_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary_path.replace(path)


def next_report_path(label: str) -> Path:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    path = RESULTS_DIR / f"{label}.json"
    sequence = 2
    while path.exists():
        path = RESULTS_DIR / f"{label}-{sequence}.json"
        sequence += 1
    return path


async def grade_result(result: dict) -> None:
    result["business_accuracy"] = score_business(result)
    result["agent_reply_quality"] = await judge_reply(result)


async def grade_existing_report(report: dict, output_path: Path) -> dict:
    for result in report["results"]:
        await grade_result(result)
        summarize(report)
        write_report(output_path, report)
    return report


async def run_suite(
    case_ids: list[str], trials: int = 1, anchors: dict[str, datetime] | None = None,
    *, output_path: Path | None = None,
) -> dict:
    if trials < 1:
        raise ValueError("运行次数必须至少为 1")
    if not anchors:
        anchors = {"standard": datetime.fromisoformat(ANCHORS["standard"])}
    report = {
        "evaluation_nows": {label: local_now(value).isoformat(timespec="seconds") for label, value in anchors.items()},
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "model": get_model_config()["model"],
        "judge_model": get_judge_config()["model"],
        "results": [],
    }
    for label, anchor_now in anchors.items():
        for case_id in case_ids:
            for trial in range(1, trials + 1):
                variants = ("confirm", "cancel", None) if case_id == "14" else (None,)
                for variant in variants:
                    result = await run_case(case_id, anchor_now, race_preference=variant, anchor=label)
                    result["trial"] = trial
                    await grade_result(result)
                    report["results"].append(result)
                    summarize(report)
                    if output_path is not None:
                        write_report(output_path, report)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="运行真实模型的隔离 Agent 测评场景")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--case", choices=sorted(CASE_MESSAGES))
    selection.add_argument(
        "--all", action="store_true", help=f"运行全部 {len(MAIN_CASES)} 条场景（不含换说法测评）",
    )
    selection.add_argument(
        "--paraphrase", action="store_true",
        help=f"只运行换说法测评的 {len(PARAPHRASE_CASES)} 条场景（诊断用，不计入上线门槛）",
    )
    selection.add_argument(
        "--grade-report", type=Path,
        help="对已有运行报告评分，不重新调用 Agent",
    )
    parser.add_argument("--trials", type=int, default=1, help="每条场景运行次数")
    timing = parser.add_mutually_exclusive_group()
    timing.add_argument(
        "--now", type=datetime.fromisoformat,
        help="自定义测评时钟，例如 2026-11-17T10:00:00+08:00；不填时使用固定时间点 standard",
    )
    timing.add_argument(
        "--anchors", choices=["standard", "all"], default="standard",
        help="all：依次在 " + "、".join(ANCHORS) + " 三个固定时间点运行",
    )
    parser.add_argument(
        "--output", type=Path,
        help="报告路径；默认保存到 backend/evals/results/",
    )
    args = parser.parse_args()

    if args.grade_report is not None:
        if not args.grade_report.is_file():
            parser.error(f"找不到运行报告：{args.grade_report}")
        report = json.loads(args.grade_report.read_text(encoding="utf-8"))
        case_ids = {item["case_id"] for item in report["results"]}
        label = next(iter(case_ids)) if len(case_ids) == 1 else "all"
        output_path = args.output or next_report_path(label)
        report["judge_model"] = get_judge_config()["model"]
        report["graded_at"] = datetime.now(timezone.utc).isoformat()
        report = asyncio.run(grade_existing_report(report, output_path))
        print(f"评分完成：{output_path}\n{json.dumps(report['summary'], ensure_ascii=False)}")
        return

    missing = [name for name, value in get_model_config().items() if not value]
    if missing:
        raise SystemExit(
            f"缺少模型环境配置：{', '.join(missing)}；"
            "请填写项目根目录的 .env"
        )
    case_ids = (
        MAIN_CASES if args.all else sorted(PARAPHRASE_CASES) if args.paraphrase else [args.case or "01"]
    )
    report_name = "all" if args.all else "paraphrase" if args.paraphrase else case_ids[0]
    output_path = args.output or next_report_path(report_name)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if args.now is not None:
        anchors = {"custom": args.now}
    else:
        labels = ANCHORS if args.anchors == "all" else {"standard": ANCHORS["standard"]}
        anchors = {label: datetime.fromisoformat(value) for label, value in labels.items()}
    report = asyncio.run(run_suite(
        case_ids, args.trials, anchors, output_path=output_path,
    ))
    print(f"测评完成：{output_path}\n{json.dumps(report['summary'], ensure_ascii=False)}")


if __name__ == "__main__":
    main()
