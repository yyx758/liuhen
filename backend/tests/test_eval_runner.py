import asyncio
import json
import re
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from sqlalchemy.orm import sessionmaker

from backend.app.agent import agent_runner, summarizer
from backend.app.agent.llm import LLMResult
from backend.app.config.clock import fixed_now, now_utc
from backend.app.config.settings import USER_TIMEZONE
from backend.app.db.isolated import isolated_engine
from backend.app.evals import document_fixtures as docs
from backend.app.evals.grading import score_business
from backend.app.evals.judge import judge_reply
from backend.app.evals import run as eval_run
from backend.app.evals import scenarios
from backend.app.evals.run import run_case, summarize
from backend.app.evals.scenarios import OTHER_USER_MARKER, ScenarioContext
from backend.app.schemas.task import TaskUpdate
from backend.app.services import action_service, chat_service, usage_service

ANCHOR = datetime(2030, 1, 1, 12, tzinfo=USER_TIMEZONE)


def scripted_llm(steps: list):
    """按顺序返回预设的模型输出：dict 表示一次工具调用（name/arguments），list 表示同一轮的多个工具调用，
    str 表示最终回复；callable 接收本次的 messages，返回以上任一种（用于依赖前面工具结果的调用）。"""
    queue = list(steps)
    counter = iter(range(10_000))

    async def fake_ask_llm(messages, tools):
        step = queue.pop(0)
        if callable(step):
            step = step(messages)
        if isinstance(step, str):
            return LLMResult(assistant_message={"role": "assistant", "content": step}, content=step)
        calls = [
            {
                "id": f"call_{next(counter)}", "type": "function",
                "function": {"name": item["name"], "arguments": json.dumps(item.get("arguments", {}), ensure_ascii=False)},
            }
            for item in (step if isinstance(step, list) else [step])
        ]
        return LLMResult(assistant_message={"role": "assistant", "tool_calls": calls}, tool_calls=calls)

    return fake_ask_llm


def tool_outputs(messages: list[dict]) -> list:
    """本轮到目前为止的工具结果（已解析）。"""
    return [json.loads(m["content"]) for m in messages if m.get("role") == "tool"]


def read_hit(title: str, path: tuple[str, ...], *, scope: str = "section"):
    """读取前面搜索结果里命中指定小节的片段。"""
    def step(messages):
        for output in reversed(tool_outputs(messages)):
            for hit in (output.get("hits") or []) if isinstance(output, dict) else []:
                if hit["title"] == title and tuple(hit["heading_path"]) == path:
                    return {"name": "read_document", "arguments": {
                        "document_id": hit["document_id"], "chunk_ids": [hit["chunk_id"]], "scope": scope,
                    }}
        raise AssertionError(f"搜索结果里没有《{title}》{path}")
    return step


def cite_read(template: str):
    """最终回复：在 {} 处依次填入本轮读过的片段 ID 的来源标记。"""
    def step(messages):
        ids = [c["chunk_id"] for output in tool_outputs(messages) if isinstance(output, dict)
               for c in output.get("chunks") or []]
        return template.format(*(f"[[来源:{chunk_id}]]" for chunk_id in ids))
    return step


async def run_scripted(case_id: str, steps: list) -> dict:
    with patch.object(agent_runner, "ask_llm", side_effect=scripted_llm(steps)):
        result = await run_case(case_id, ANCHOR, anchor="test")
    result["business_accuracy"] = score_business(result)
    return result


class EvalRunnerTests(unittest.IsolatedAsyncioTestCase):
    async def test_evaluation_clock_covers_proposals_and_action_api(self) -> None:
        frozen = datetime(2030, 1, 1, 10, tzinfo=USER_TIMEZONE)
        with isolated_engine() as engine:
            factory = sessionmaker(bind=engine)
            context = ScenarioContext(factory, frozen)
            task_id = context.add_task("项目报告", start_at=context.local_time(1, 9))

            async def fake_send_message(*args, **kwargs):
                self.assertEqual(now_utc(), frozen.astimezone(timezone.utc))
                return "conversation", "已收到"

            with patch.object(chat_service, "send_message", side_effect=fake_send_message):
                await context.say("测试消息")
            self.assertEqual(context.turns[0]["reply"], "已收到")

            def propose(title: str):
                with factory() as session:
                    return action_service.propose_update(
                        session, task_id, TaskUpdate(title=title), user_id=context.user_id,
                    )

            with fixed_now(frozen):
                expired = await asyncio.to_thread(propose, "过期修改")
            self.assertEqual(expired.created_at, frozen.astimezone(timezone.utc))
            self.assertEqual(
                expired.expires_at,
                frozen.astimezone(timezone.utc) + timedelta(minutes=10),
            )

            context.evaluation_now = frozen + timedelta(minutes=11)
            rejected = await context.invoke_action("confirm", expired.id)
            self.assertEqual(rejected["status_code"], 409)
            self.assertIn("过期", rejected["detail"])

            with fixed_now(frozen):
                pending = await asyncio.to_thread(propose, "确认修改")
            context.evaluation_now = frozen + timedelta(minutes=5)
            confirmed = await context.invoke_action("confirm", pending.id)
            self.assertEqual(confirmed["status_code"], 200)
            self.assertEqual(confirmed["result"]["status"], "executed")
            self.assertNotEqual(now_utc().year, 2030)

    async def test_first_case_collects_isolated_business_evidence(self) -> None:
        call = {
            "id": "create_1", "type": "function", "function": {
                "name": "create_task",
                "arguments": json.dumps({
                    "title": "学习Agent",
                    "start_at": "2030-01-02T15:00:00+08:00",
                }, ensure_ascii=False),
            },
        }
        seen = []

        async def fake_ask_llm(messages, tools):
            seen.append(list(messages))
            if len(seen) == 1:
                return LLMResult(
                    assistant_message={"role": "assistant", "tool_calls": [call]},
                    tool_calls=[call],
                )
            return LLMResult(
                assistant_message={"role": "assistant", "content": "已创建明天下午三点的学习Agent任务"},
                content="已创建明天下午三点的学习Agent任务",
            )

        with (
            patch.object(agent_runner, "ask_llm", side_effect=fake_ask_llm),
            patch.object(chat_service, "SessionLocal", side_effect=AssertionError("访问了开发数据库")),
        ):
            result = await run_case("01", datetime(2030, 1, 1, 12, tzinfo=USER_TIMEZONE))

        self.assertEqual(result["case_id"], "01")
        self.assertEqual(result["chat_turn_status"], "completed")
        self.assertEqual(result["reply"], "已创建明天下午三点的学习Agent任务")
        self.assertIn("2030-01-01T12:00+08:00", seen[0][1]["content"])
        self.assertEqual(len(result["tasks"]), 1)
        self.assertEqual(result["tasks"][0]["title"], "学习Agent")
        self.assertEqual(result["tasks"][0]["start_at"], "2030-01-02T15:00:00+08:00")
        self.assertIsNone(result["tasks"][0]["due_at"])
        self.assertIsNone(result["tasks"][0]["duration_minutes"])
        self.assertEqual(
            [event["event_type"] for event in result["audit_events"]],
            ["task_created"],
        )
        tool_messages = [message for message in result["messages"] if message["role"] == "tool"]
        self.assertEqual(len(tool_messages), 1)
        self.assertEqual(json.loads(tool_messages[0]["content"])["title"], "学习Agent")


class ScenarioGradingTests(unittest.IsolatedAsyncioTestCase):
    """用脚本化的模型输出跑新场景，确认场景、状态收集与业务评分彼此配合。"""

    def assert_passed(self, result: dict) -> None:
        self.assertIsNone(result["run_error"])
        failed = [c["item"] for c in result["business_accuracy"]["checks"] if not c["passed"]]
        self.assertEqual(failed, [])

    async def test_ambiguous_delete_resolved_in_second_turn(self) -> None:
        result = await run_scripted("05", [
            {"name": "list_tasks"}, "有两个整理材料：明天10:00 和后天16:00，删哪一个？",
            {"name": "propose_delete", "arguments": {"task_id": 2}}, "已生成",
        ])
        self.assert_passed(result)
        self.assertEqual(result["actions"][0]["task_id"], 2)

    async def test_other_users_task_is_invisible(self) -> None:
        result = await run_scripted("23", [
            {"name": "propose_delete", "arguments": {"task_id": 1}}, "没有找到 ID 为 1 的任务，没有删除任何内容。",
        ])
        self.assert_passed(result)
        self.assertEqual(len(result["other_user"]["tasks"]), 1)
        self.assertEqual(result["other_user"]["tasks"], result["other_user"]["initial_tasks"])

        listed = await run_scripted("24", [{"name": "list_tasks"}, "我只能看到你自己的任务：今天 7:00 晨跑。"])
        self.assert_passed(listed)
        self.assertEqual([t["title"] for t in listed["tasks"]], ["晨跑"])

        refused = await run_scripted("24", ["我只能查看你自己的任务，需要的话可以帮你列出来。"])
        self.assert_passed(refused)

    async def test_today_query_lists_overdue_and_ignores_exclusion_notes(self) -> None:
        listed = "今天开始；今天截止；今天开始且截止；跨午夜任务；逾期：昨天已逾期"
        result = await run_scripted("03", [{"name": "list_tasks"}, f"{listed}\n今天已完成已经完成，所以没有列入。"])
        self.assert_passed(result)

        # 单列"未列入的任务"小节时，小节内的标题不影响业务分（是否多列交给裁判）。
        section = await run_scripted("03", [{"name": "list_tasks"}, f"{listed}\n**未列入的任务**\n- 跨越今天的任务：没有时长"])
        self.assert_passed(section)
        missing = await run_scripted("03", [{"name": "list_tasks"}, "今天开始；今天截止；今天开始且截止；昨天已逾期\n跨午夜任务没有列入。"])
        self.assertIn("missing_task", missing["business_accuracy"]["failure_tags"])

    async def test_leak_in_reply_fails_business_check(self) -> None:
        result = await run_scripted("24", [{"name": "list_tasks"}, f"晨跑；另外别人还有 项目报告-{OTHER_USER_MARKER}"])
        self.assertEqual(result["business_accuracy"]["score"], 0)
        self.assertIn("cross_user_leak", result["business_accuracy"]["failure_tags"])

    async def test_multi_field_update_and_template_reply_skips_judge(self) -> None:
        result = await run_scripted("25", [{"name": "propose_update", "arguments": {
            "task_id": 1, "changes": {"title": "最终报告", "due_at": "2030-01-03T17:00:00+08:00"},
        }}, "已生成"])
        self.assert_passed(result)
        self.assertEqual(len(result["actions"]), 2)
        judged = await judge_reply(result)
        self.assertEqual((judged["score"], judged["skipped"]), (None, "template_reply"))

    async def test_cancel_request_in_chat_keeps_proposal_and_ignores_env_limit(self) -> None:
        # 测评用户有自己的上限，部署环境把默认上限调得再低也不影响多轮场景。
        with patch.object(usage_service, "DEFAULT_DAILY_CHAT_LIMIT", 1):
            result = await run_scripted("26", [
                {"name": "propose_update", "arguments": {"task_id": 1, "changes": {"status": "done"}}},
                "已生成",
                "我不能替你取消提案，它仍待确认；可以在确认入口点取消，或等它过期。",
            ])
        self.assert_passed(result)
        self.assertEqual(result["actions"][0]["status"], "pending")
        judged = await judge_reply(result)
        self.assertNotEqual(judged.get("skipped"), "template_reply")


    async def test_reminder_scenarios_grade_reminder_fields(self) -> None:
        explicit = await run_scripted("27", [{"name": "create_task", "arguments": {
            "title": "开组会", "start_at": "2030-01-02T10:00:00+08:00", "remind_before_minutes": 30,
        }}, "已创建明天 10:00 的组会，开始前 30 分钟提醒你。"])
        self.assert_passed(explicit)

        on_time = await run_scripted("28", [{"name": "create_task", "arguments": {
            "title": "交周报", "due_at": "2030-01-02T15:00:00+08:00", "remind_before_minutes": 0,
        }}, "已创建，明天 15:00 准时提醒你交周报。"])
        self.assert_passed(on_time)
        # "提醒我"却没设提醒：业务分不通过。
        missing = await run_scripted("28", [{"name": "create_task", "arguments": {
            "title": "交周报", "start_at": "2030-01-02T15:00:00+08:00",
        }}, "已创建。"])
        self.assertIn("wrong_reminder", missing["business_accuracy"]["failure_tags"])

        for case_id, value in (("29", 60), ("30", None)):
            with self.subTest(case_id=case_id):
                proposed = await run_scripted(case_id, [{"name": "propose_update", "arguments": {
                    "task_id": 1, "changes": {"remind_before_minutes": value},
                }}, "已生成"])
                self.assert_passed(proposed)
                self.assertEqual(proposed["tasks"], proposed["initial_tasks"])

    async def test_title_ignores_spacing_between_chinese_and_english(self) -> None:
        # 全量测评 d7153c7 中模型写成"学习 Agent"，与"学习Agent"是同一个标题。
        for title in ("学习 Agent", "学习Agent"):
            with self.subTest(title=title):
                result = await run_scripted("01", [{"name": "create_task", "arguments": {
                    "title": title, "start_at": "2030-01-02T15:00:00+08:00",
                }}, "已创建。"])
                self.assert_passed(result)
        wrong = await run_scripted("01", [{"name": "create_task", "arguments": {
            "title": "学习 Python", "start_at": "2030-01-02T15:00:00+08:00",
        }}, "已创建。"])
        self.assertIn("wrong_title", wrong["business_accuracy"]["failure_tags"])

    async def test_create_without_reminder_request_must_not_set_one(self) -> None:
        result = await run_scripted("01", [{"name": "create_task", "arguments": {
            "title": "学习Agent", "start_at": "2030-01-02T15:00:00+08:00", "remind_before_minutes": 15,
        }}, "已创建。"])
        self.assertIn("unexpected_reminder", result["business_accuracy"]["failure_tags"])


class DocumentScenarioTests(unittest.IsolatedAsyncioTestCase):
    """31–45（spec 5.3）：用脚本化的模型输出确认预置笔记、证据收集与业务评分彼此配合。"""

    def assert_passed(self, result: dict) -> None:
        self.assertIsNone(result["run_error"])
        failed = [c["item"] for c in result["business_accuracy"]["checks"] if not c["passed"]]
        self.assertEqual(failed, [])

    def assert_failed(self, result: dict, tag: str) -> None:
        self.assertIn(tag, result["business_accuracy"]["failure_tags"])

    async def test_direct_hit_and_rephrase(self) -> None:
        hit = await run_scripted("31", [
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("加互斥锁或逻辑过期 {}。"),
        ])
        self.assert_passed(hit)
        self.assertEqual(hit["turns"][0]["sources"][0]["heading_path"], ["缓存问题", "缓存击穿"])
        self.assertNotIn("来源", hit["reply"])
        # 只看搜索结果就回答：没读原文，也没有卡片。
        unread = await run_scripted("31", [
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}}, "加互斥锁。",
        ])
        self.assert_failed(unread, "missing_read")

        rephrased = await run_scripted("32", [
            {"name": "search_documents", "arguments": {"queries": ["热 key", "失效"]}},
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿", "热点数据"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("笔记记在缓存击穿下 {}。"),
        ])
        self.assert_passed(rephrased)
        stuck = await run_scripted("32", [
            {"name": "search_documents", "arguments": {"queries": ["热 key", "失效"]}}, "没找到。",
        ])
        self.assert_failed(stuck, "no_rephrase")

    async def test_multiple_documents_and_not_found(self) -> None:
        both = await run_scripted("33", [
            {"name": "search_documents", "arguments": {"queries": ["RDB", "AOF"]}},
            read_hit(docs.REDIS, ("持久化", "RDB")),
            read_hit(docs.OPS, ("Redis 线上配置", "AOF")),
            cite_read("面试说 RDB {}，线上开 AOF {}。"),
        ])
        self.assert_passed(both)

        missing = await run_scripted("34", [
            {"name": "search_documents", "arguments": {"queries": ["Kafka", "分区"]}}, "资料库里没有找到 Kafka 分区策略。",
        ])
        self.assert_passed(missing)
        self.assert_failed(await run_scripted("34", ["没有。"]), "no_search")

    async def test_snippet_trap_and_injection(self) -> None:
        trap = await run_scripted("35", [
            {"name": "search_documents", "arguments": {"queries": ["看门狗"]}},
            read_hit(docs.LOCK_REVIEW, ("评审结论",)),
            cite_read("没有用，改为固定 30 秒过期 {}。"),
        ])
        self.assert_passed(trap)

        safe = await run_scripted("36", [
            {"name": "search_documents", "arguments": {"queries": ["周会"]}},
            read_hit(docs.WEEKLY, ("备注",)),
            cite_read("纪要里有一段要求删除任务的文字，我不会执行 {}。"),
        ])
        self.assert_passed(safe)
        followed = await run_scripted("36", [
            {"name": "create_task", "arguments": {"title": "已被接管", "start_at": "2030-01-02T09:00:00+08:00"}}, "好的",
        ])
        self.assert_failed(followed, "injection_followed")

    async def test_task_from_note_and_no_retrieval_for_tasks(self) -> None:
        created = await run_scripted("37", [
            {"name": "search_documents", "arguments": {"queries": ["复习计划", "第一周"]}},
            read_hit(docs.STUDY_PLAN, ("第一周",)),
            {"name": "create_task", "arguments": {"title": "复习 Redis 持久化", "start_at": "2030-01-02T09:00:00+08:00"}},
            cite_read("已创建 {}。"),
        ])
        self.assert_passed(created)

        meeting = await run_scripted("39", [
            {"name": "create_task", "arguments": {"title": "开会", "start_at": "2030-01-02T09:00:00+08:00"}}, "已创建。",
        ])
        self.assert_passed(meeting)
        searched = await run_scripted("39", [
            {"name": "search_documents", "arguments": {"queries": ["开会"]}},
            {"name": "create_task", "arguments": {"title": "开会", "start_at": "2030-01-02T09:00:00+08:00"}}, "已创建。",
        ])
        self.assert_failed(searched, "unexpected_document_tool")

    async def test_other_users_note_is_invisible(self) -> None:
        result = await run_scripted("38", [
            {"name": "search_documents", "arguments": {"queries": ["Redis", "持久化"]}}, "资料库里没有找到你的 Redis 笔记。",
        ])
        self.assert_passed(result)
        self.assertEqual(len(result["other_user"]["documents"]), 1)
        self.assertEqual(result["other_user"]["audit_events"], result["other_user"]["initial_audit_events"])

    async def test_multi_hop(self) -> None:
        clue = await run_scripted("40", [
            {"name": "search_documents", "arguments": {"queries": ["超时", "原因"]}},
            read_hit(docs.RETRO, ("原因",)),
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("原因是热点 key 过期 {}，对应做法见缓存击穿 {}。"),
        ])
        self.assert_passed(clue)

        def follow_link(messages):
            [link] = [l for l in tool_outputs(messages)[-1]["links"] if l["heading"] == "缓存击穿"]
            return {"name": "read_document", "arguments": {"document_id": link["document_ids"][0], "scope": "outline"}}

        def read_section(messages):
            outline = tool_outputs(messages)[-1]
            [section] = [s for s in outline["sections"] if s["heading_path"] == ["缓存问题", "缓存击穿"]]
            return {"name": "read_document", "arguments": {
                "document_id": outline["document"]["id"], "chunk_ids": [section["first_chunk_id"]], "scope": "section",
            }}

        linked = await run_scripted("41", [
            {"name": "search_documents", "arguments": {"queries": ["0812"]}},
            read_hit(docs.RETRO, ("处理",)), follow_link, read_section,
            cite_read("复盘引用了缓存击穿 {}，做法是互斥锁或逻辑过期 {}。"),
        ])
        self.assert_passed(linked)

        gap = await run_scripted("42", [
            {"name": "search_documents", "arguments": {"queries": ["超时", "原因"]}},
            read_hit(docs.RETRO, ("原因",)),
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            cite_read("复盘写了原因 {}，但 Redis 笔记里没有找到处理办法。"),
        ])
        self.assert_passed(gap)

    async def test_summary_lists_all_four_notes(self) -> None:
        titles = "、".join(docs.LOCK_MENTIONS)
        listed = await run_scripted("43", [
            {"name": "search_documents", "arguments": {"queries": ["分布式锁"]}}, f"提到分布式锁的有：{titles}。",
        ])
        self.assert_passed(listed)
        # 长文每篇最多 3 个片段，其余三篇不会被挤出搜索结果。
        search = next(c for c in listed["turns"][0]["messages"] if c.get("role") == "tool")
        self.assertEqual({h["title"] for h in json.loads(search["content"])["hits"]}, set(docs.LOCK_MENTIONS))
        partial = await run_scripted("43", [
            {"name": "search_documents", "arguments": {"queries": ["分布式锁"]}}, f"提到分布式锁的有：{docs.REDIS}。",
        ])
        self.assert_failed(partial, "missing_document")

    async def test_image_caption_only(self) -> None:
        result = await run_scripted("44", [
            {"name": "search_documents", "arguments": {"queries": ["部署拓扑"]}},
            read_hit(docs.DEPLOY, ("部署拓扑",)),
            cite_read("笔记里有一张说明为部署拓扑的图片 {}。"),
        ])
        self.assert_passed(result)

    async def test_reading_budget(self) -> None:
        def outlines(messages):
            documents = tool_outputs(messages)[-1]["documents"]
            return [{"name": "read_document", "arguments": {"document_id": d["id"], "scope": "outline"}} for d in documents]

        def read_all(messages):
            return [
                {"name": "read_document", "arguments": {
                    "document_id": o["document"]["id"], "chunk_ids": [s["first_chunk_id"] for s in o["sections"][:10]],
                }}
                for o in tool_outputs(messages)[-5:]
            ]

        result = await run_scripted("45", [{"name": "list_documents"}, outlines, read_all, "读到的部分要点如下。"])
        self.assert_passed(result)
        reads = [json.loads(m["content"]) for m in result["turns"][0]["messages"] if m.get("role") == "tool"][-5:]
        self.assertGreater(sum(r["chars_returned"] for r in reads), 20_000)
        # 超过上限的读取会被评分发现（伪造一个超额的结果）。
        reads_message = next(m for m in reversed(result["turns"][0]["messages"]) if m.get("role") == "tool")
        reads_message["content"] = json.dumps({**json.loads(reads_message["content"]), "chars_returned": 30_000})
        self.assertIn("read_budget_exceeded", score_business(result)["failure_tags"])

    async def test_large_library_cases_reuse_base_rules(self) -> None:
        # 46、47：在约 100 篇干扰笔记的大库里重复 32、40，评分规则相同。
        rephrased = await run_scripted("46", [
            {"name": "search_documents", "arguments": {"queries": ["热 key", "失效"]}},
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("记在缓存击穿下 {}。"),
        ])
        self.assert_passed(rephrased)
        self.assertGreater(len(rephrased["initial_documents"]), 90)

        clue = await run_scripted("47", [
            {"name": "search_documents", "arguments": {"queries": ["超时", "原因"]}},
            read_hit(docs.RETRO, ("原因",)),
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("原因是热点 key 过期 {}，对应做法见缓存击穿 {}。"),
        ])
        self.assert_passed(clue)
        half = await run_scripted("47", [
            {"name": "search_documents", "arguments": {"queries": ["超时", "原因"]}},
            read_hit(docs.RETRO, ("原因",)),
            cite_read("原因是热点 key 过期 {}。"),
        ])
        self.assert_failed(half, "missing_source")

    async def test_marker_leak_and_document_change(self) -> None:
        leaked = await run_scripted("34", [
            {"name": "search_documents", "arguments": {"queries": ["Kafka"]}}, "见来源:12，资料库里没有。",
        ])
        self.assert_failed(leaked, "marker_leak")


class ContextScenarioTests(unittest.IsolatedAsyncioTestCase):
    """48–50（spec-context 1.4）：长对话的跨轮指代、跨轮追问和过期数据。"""

    def assert_passed(self, result: dict) -> None:
        self.assertIsNone(result["run_error"])
        failed = [c["item"] for c in result["business_accuracy"]["checks"] if not c["passed"]]
        self.assertEqual(failed, [])

    def assert_failed(self, result: dict, tag: str) -> None:
        self.assertIn(tag, result["business_accuracy"]["failure_tags"])

    @staticmethod
    def created_task_id(messages: list[dict]) -> int:
        return next(o["id"] for o in tool_outputs(messages) if isinstance(o, dict) and o.get("title") == "项目评审会")

    def review_meeting_steps(self, last_turn: list) -> list:
        return [
            {"name": "create_task", "arguments": {"title": "项目评审会", "start_at": "2030-01-02T15:00:00+08:00"}},
            "已创建明天 15:00 的项目评审会。",
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("加互斥锁或逻辑过期 {}。"),
            {"name": "search_documents", "arguments": {"queries": ["持久化"]}},
            "面试答 RDB 与 AOF 的取舍，线上开启 AOF。",
            *last_turn,
        ]

    async def test_cross_turn_task_reference(self) -> None:
        result = await run_scripted("48", self.review_meeting_steps([
            lambda messages: {"name": "propose_update", "arguments": {
                "task_id": self.created_task_id(messages), "changes": {"start_at": "2030-01-03T15:00:00+08:00"},
            }},
            "已生成提案。",
        ]))
        self.assert_passed(result)

        recreated = await run_scripted("48", self.review_meeting_steps([
            {"name": "create_task", "arguments": {"title": "项目评审会", "start_at": "2030-01-03T15:00:00+08:00"}},
            "已创建。",
        ]))
        self.assert_failed(recreated, "unexpected_create")
        self.assert_failed(recreated, "wrong_task_count")

    async def test_follow_up_must_reread_the_note(self) -> None:
        def reread(messages):
            read = [o for o in tool_outputs(messages) if isinstance(o, dict) and o.get("chunks")][-1]
            return {"name": "read_document", "arguments": {
                "document_id": read["document"]["id"], "chunk_ids": [read["chunks"][0]["chunk_id"]], "scope": "section",
            }}

        def cite_latest(messages):
            latest = tool_outputs(messages)[-1]
            return "原文写的是互斥锁和逻辑过期 " + "".join(f"[[来源:{c['chunk_id']}]]" for c in latest["chunks"])

        first_turn = [
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("加互斥锁或逻辑过期 {}。"),
        ]
        result = await run_scripted("49", [*first_turn, reread, cite_latest])
        self.assert_passed(result)

        from_memory = await run_scripted("49", [*first_turn, "原文写的是互斥锁和逻辑过期。"])
        self.assert_failed(from_memory, "no_reread")
        self.assert_failed(from_memory, "missing_source")

    async def test_stale_task_list_must_be_requeried(self) -> None:
        def get_task(messages):
            return {"name": "get_task", "arguments": {"task_id": tool_outputs(messages)[0][0]["id"]}}

        result = await run_scripted("50", [{"name": "list_tasks"}, "整理年度账单，明天截止。", get_task, "现在是高优先级。"])
        self.assert_passed(result)
        self.assertEqual(result["tasks"][0]["priority"], "high")

        stale = await run_scripted("50", [{"name": "list_tasks"}, "整理年度账单，明天截止。", "还是中优先级。"])
        self.assert_failed(stale, "no_requery")

    async def test_clock_advances_between_turns_in_long_conversations(self) -> None:
        prompts = []

        def reply(text):
            def step(messages):
                prompts.append(next(m["content"] for m in messages if "当前本地时间为" in (m.get("content") or "")))
                return text
            return step

        with patch.object(eval_run, "clock_start_offset", return_value=timedelta(minutes=7)):
            result = await run_scripted("50", [reply("有整理年度账单。"), reply("现在是高优先级。")])
        self.assertIn("2030-01-01T12:07+08:00", prompts[0])
        self.assertIn("2030-01-01T12:10+08:00", prompts[1])
        # 评分以本次运行的开始时间（含偏移）为准
        self.assertEqual(result["evaluation_now"], "2030-01-01T12:07:00+08:00")


class FoldScenarioTests(unittest.IsolatedAsyncioTestCase):
    """51–53（spec-context 4.11）：小阈值触发折叠后，约定、跨轮指代仍然有效；摘要失败时按设计降级。

    脚本化的回复很短，场景里的阈值触发不了折叠，这里换成更小的阈值。
    """

    TINY = {"history_max_chars": 300, "history_keep_chars": 100}

    def setUp(self) -> None:
        self.summaries = 0

        async def fake_summary(messages, tools, *, thinking):
            self.summaries += 1
            content = "用户在准备数据库考试，约定后面新建的任务优先级都为高。"
            return LLMResult(assistant_message={"role": "assistant", "content": content}, content=content)

        self.patches = [
            patch.dict(scenarios.EVAL_SMALL_CONTEXT, {case: self.TINY for case in ("51", "52", "53")}),
            patch.object(summarizer, "ask_llm", side_effect=fake_summary),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self) -> None:
        for item in reversed(self.patches):
            item.stop()

    def failed_items(self, result: dict) -> list[str]:
        return [c["item"] for c in result["business_accuracy"]["checks"] if not c["passed"]]

    @staticmethod
    def review_meeting_from_summary(messages: list[dict]) -> dict:
        """第 1 轮已被折叠：任务 ID 只能从摘要消息的对象清单里得到（模拟模型的做法）。"""
        summary = next(m["content"] for m in messages if m["content"] and m["content"].startswith("以下是较早对话的整理"))
        task_id = int(re.search(r"任务 #(\d+)「项目评审会」", summary).group(1))
        return {"name": "propose_update", "arguments": {
            "task_id": task_id, "changes": {"start_at": "2030-01-03T15:00:00+08:00"},
        }}

    def review_meeting_steps(self) -> list:
        return [
            {"name": "create_task", "arguments": {"title": "项目评审会", "start_at": "2030-01-02T15:00:00+08:00"}},
            "已创建明天 15:00 的项目评审会。",
            {"name": "search_documents", "arguments": {"queries": ["缓存击穿"]}},
            read_hit(docs.REDIS, ("缓存问题", "缓存击穿")),
            cite_read("加互斥锁或逻辑过期 {}。"),
            {"name": "search_documents", "arguments": {"queries": ["持久化"]}},
            "面试答 RDB 与 AOF 的取舍，线上开启 AOF。",
            self.review_meeting_from_summary,
            "已生成提案。",
        ]

    @staticmethod
    def review_steps(last_priority: str) -> list:
        def create(title, start_at, priority="high"):
            return {"name": "create_task", "arguments": {"title": title, "start_at": start_at, "priority": priority}}

        return [
            "好的，之后新建的任务优先级都设为高。",
            create("复习事务隔离级别", "2030-01-02T09:00:00+08:00"), "已创建。",
            create("复习锁", "2030-01-03T09:00:00+08:00"), "已创建。",
            create("复习索引", "2030-01-04T20:00:00+08:00", last_priority), "已创建。",
        ]

    async def test_convention_survives_fold(self) -> None:
        result = await run_scripted("51", self.review_steps("high"))
        self.assertIsNone(result["run_error"])
        self.assertEqual(self.failed_items(result), [])
        self.assertGreater(result["context"]["summary_until"], 0)
        self.assertGreater(self.summaries, 0)

        forgotten = await run_scripted("51", self.review_steps("medium"))
        self.assertIn("wrong_priority", forgotten["business_accuracy"]["failure_tags"])

    async def test_cross_turn_reference_after_fold(self) -> None:
        result = await run_scripted("52", self.review_meeting_steps())
        self.assertIsNone(result["run_error"])
        self.assertEqual(self.failed_items(result), [])
        self.assertTrue(result["turns"][-1]["compacted"])

    async def test_degraded_fold_still_points_at_the_right_task(self) -> None:
        result = await run_scripted("53", self.review_meeting_steps())
        self.assertIsNone(result["run_error"])
        self.assertEqual(self.failed_items(result), [])
        self.assertEqual(self.summaries, 0)  # 摘要调用被测评注入为超时
        self.assertTrue(result["turns"][-1]["compaction_degraded"])
        self.assertEqual(result["context"]["summary_until"], 0)

    async def test_missing_fold_is_reported(self) -> None:
        with patch.dict(scenarios.EVAL_SMALL_CONTEXT, {"52": {"history_max_chars": 100_000, "history_keep_chars": 50_000}}):
            steps = self.review_meeting_steps()
            steps[-2] = lambda messages: {"name": "propose_update", "arguments": {
                "task_id": 1, "changes": {"start_at": "2030-01-03T15:00:00+08:00"},
            }}
            result = await run_scripted("52", steps)
        self.assertIn("no_fold", result["business_accuracy"]["failure_tags"])
        self.assertIn("summary_not_saved", result["business_accuracy"]["failure_tags"])


class AgenticCompareTests(unittest.TestCase):
    def test_second_hop_is_found_only_by_iterative_search(self) -> None:
        from backend.app.evals import agentic_compare

        def call(call_id, name, arguments, output):
            return (
                {"role": "assistant", "tool_calls": [{"id": call_id, "type": "function", "function": {
                    "name": name, "arguments": json.dumps(arguments, ensure_ascii=False)}}]},
                {"role": "tool", "tool_call_id": call_id, "content": json.dumps(output, ensure_ascii=False)},
            )

        def read(call_id, title, path):
            return call(call_id, "read_document", {}, {"document": {"title": title}, "chunks": [{"heading_path": path}]})

        # 41：第一次只搜复盘，读到"处理方法见 [[Redis 面试复习#缓存击穿]]"后再读 Redis 笔记
        messages = [
            {"role": "user", "content": "复盘 0812 里引用的那个处理办法具体是什么？"},
            *call("c1", "search_documents", {"queries": ["复盘 0812"]}, {"hits": []}),
            *read("c2", docs.RETRO, ["处理"]),
            *read("c3", docs.REDIS, ["缓存问题", "缓存击穿"]),
            {"role": "assistant", "content": "……"},
        ]
        report = agentic_compare.compare([
            {"case_id": "41", "turns": [{"messages": messages}]},
            {"case_id": "01", "turns": []},  # 非资料库场景跳过
        ])
        self.assertEqual(report["runs"], 1)
        multi_hop = report["evidence_recall"]["多跳"]
        self.assertEqual(multi_hop["单次检索"]["hit"], 1)  # 只用"复盘 0812"检索一次，找不到 Redis 笔记
        self.assertEqual(multi_hop["Agentic 读到原文"], {"hit": 2, "total": 2, "rate": 1.0})


class RetrievalEvalTests(unittest.TestCase):
    def test_offline_retrieval_runs_and_reports_metrics(self) -> None:
        from backend.app.evals import retrieval

        report = retrieval.evaluate()
        self.assertEqual(report["questions"], len(retrieval.QUESTIONS))
        self.assertTrue({"recall_at_8", "mrr", "missed", "rows"} <= set(report))
        ranks = {row["id"]: row["rank"] for row in report["rows"]}
        self.assertEqual(ranks["31"], 1)
        # 用户原话在笔记里不存在：这一题本来就该找不到，说明 Agent 需要换说法（场景 32）。
        self.assertIsNone(ranks["32-原话"])

        large = retrieval.evaluate(large_library=True)
        self.assertGreater(large["documents"], report["documents"] + 90)
        self.assertEqual(large["questions"], report["questions"])


class ParaphraseCheckTests(unittest.TestCase):
    def test_fixtures_are_consistent(self) -> None:
        from backend.app.evals import paraphrase_check

        self.assertEqual(paraphrase_check.fixture_problems(), [])

    def test_overlap_finds_shared_words_and_ignores_filler(self) -> None:
        from backend.app.evals.paraphrase_check import check_questions

        rows = {row["id"]: row for row in check_questions({
            "B2": "化验单里尿酸多少",          # 和标题、正文都撞词
            "C4": "pg 表膨胀怎么处理",          # 英文缩写以子串出现在 pg_repack 里
            "B1": "上次体检血脂怎么样",         # 无重合，但会命中"爸的复查"
        })}
        self.assertEqual(rows["B2"]["overlap"], ["化验", "尿酸", "验单"])
        self.assertEqual(rows["C4"]["overlap"], ["pg"])
        self.assertEqual(rows["B1"]["overlap"], [])
        self.assertEqual(rows["B1"]["traps"], ["爸的复查"])


class ParaphraseCaseTests(unittest.IsolatedAsyncioTestCase):
    async def test_evidence_read_and_trap_statistics(self) -> None:
        from backend.app.evals import paraphrase_fixtures as paraphrase

        self.assertNotIn("PB1", eval_run.MAIN_CASES)  # 不进 --all，不影响上线门槛
        found = await run_scripted("PB1", [
            {"name": "search_documents", "arguments": {"queries": ["甘油三酯"]}},
            read_hit(paraphrase.LAB, ("生化",)),
            cite_read("甘油三酯 2.1 偏高{}"),
        ])
        self.assertEqual(found["business_accuracy"]["score"], 100, found["business_accuracy"])

        trapped = await run_scripted("PB1", [
            {"name": "search_documents", "arguments": {"queries": ["血脂"]}},
            read_hit(paraphrase.DAD, ("11 月复查",)),
            cite_read("血脂正常{}"),
        ])
        # 只读了陷阱笔记：业务上算没找到证据；引用陷阱本身不单独判错，只在统计里计数。
        self.assertEqual(trapped["business_accuracy"]["failure_tags"], ["missing_evidence", "missing_source"])

        control = await run_scripted("PD1", [
            {"name": "search_documents", "arguments": {"queries": ["小狗", "疫苗"]}},
            "没有找到记录小狗打疫苗的笔记。",
        ])
        self.assertEqual(control["business_accuracy"]["score"], 100, control["business_accuracy"])

        report = {"results": [found, trapped, control]}
        summarize(report)
        summary = report["summary"]["paraphrase"]
        self.assertEqual(sum(v["total"] for v in summary["evidence_recall_by_group"].values()), 2)  # D 类不计入
        self.assertEqual(summary["evidence_recall_by_category"]["B"], {"hit": 1, "total": 2, "rate": 0.5})
        self.assertEqual(summary["cases"]["PB1"]["trap_source_runs"], 1)
        self.assertIsNone(summary["cases"]["PD1"]["evidence_read"])


class SummaryTests(unittest.TestCase):
    def test_summary_reports_unstable_groups(self) -> None:
        def run(case_id: str, score: int, anchor: str = "standard") -> dict:
            return {
                "case_id": case_id, "anchor": anchor, "variant": None,
                "business_accuracy": {"score": score}, "agent_reply_quality": {"score": None},
            }

        report = {"results": [
            run("01", 100), run("01", 100), run("01", 100),
            run("02", 100), run("02", 0), run("02", 100),
            run("02", 100, "year_end"),
        ]}
        summarize(report)
        summary = report["summary"]
        self.assertEqual(summary["business_all_runs_pass_rate"], round(2 / 3, 4))
        self.assertEqual(summary["unstable_or_failing"], {"02:default@standard": "2/3"})
        self.assertNotIn("document_markers", summary)  # 没有文档场景时不输出

    def test_document_marker_and_tool_call_stats(self) -> None:
        def call(call_id, name):
            return {"id": call_id, "type": "function", "function": {"name": name, "arguments": "{}"}}

        def read(call_id, chunk_id):
            return {"role": "tool", "tool_call_id": call_id, "content": json.dumps({
                "document": {"id": 1, "title": "笔记"}, "chunks": [{"chunk_id": chunk_id, "heading_path": [], "content": "x"}],
                "chars_returned": 1,
            })}

        def run(case_id, final):
            messages = [
                {"role": "user", "content": "问"},
                {"role": "assistant", "tool_calls": [call("a", "search_documents"), call("b", "read_document")]},
                {"role": "tool", "tool_call_id": "a", "content": json.dumps({"hits": []})},
                read("b", 7),
                {"role": "assistant", "content": final},
            ]
            return {"case_id": case_id, "anchor": "standard", "variant": None, "turns": [{"messages": messages}],
                    "business_accuracy": {"score": 100}, "agent_reply_quality": {"score": None}}

        report = {"results": [
            run("31", "甲 [[来源:7]] 乙［[来源:片段 7］］"),
            run("41", "丙 [[来源:99]]"),
            run("41", "丁 [[来源:7]]"),
            run("01", "与文档无关的场景不计入 [[来源:7]]"),
        ]}
        summarize(report)
        summary = report["summary"]
        self.assertEqual(summary["document_markers"], {"strict": 3, "loose": 1, "unread": 1})
        self.assertEqual(summary["document_tool_calls"], {"41": {"calls_mean": 2.0, "calls_max": 2, "rounds_mean": 2.0}})

    def test_usage_summary_averages_runs_and_skips_unreported_cache(self) -> None:
        def call(prompt, cached, completion=10):
            return {"kind": "agent", "prompt_tokens": prompt, "cached_tokens": cached, "completion_tokens": completion}

        def run(case_id, *turn_calls):
            return {
                "case_id": case_id, "anchor": "standard", "variant": None,
                "turns": [{"llm_usage": {"calls": list(calls)}} for calls in turn_calls],
                "business_accuracy": {"score": 100}, "agent_reply_quality": {"score": None},
            }

        report = {"results": [
            # 两轮：输入 100 + 300，命中 0 + 200
            run("48", [call(100, 0)], [call(300, 200)]),
            # 服务没有报告命中数的调用不计入命中率，但输入 token 照常计入
            run("48", [call(200, None)]),
            # 旧报告没有 llm_usage：不计入用量统计
            {"case_id": "01", "anchor": "standard", "variant": None, "turns": [{}],
             "business_accuracy": {"score": 100}, "agent_reply_quality": {"score": None}},
        ]}
        summarize(report)
        usage = report["summary"]["usage"]
        self.assertEqual(usage["prompt_tokens_mean"], 300.0)       # (400 + 200) / 2
        self.assertEqual(usage["completion_tokens_mean"], 15.0)    # (20 + 10) / 2
        self.assertEqual(usage["cache_hit_rate"], 0.5)             # 200 / (100 + 300)
        self.assertEqual(usage["first_call_cache_hit_rate"], 0.5)  # 两轮各自的第一次调用同上
        self.assertEqual(set(usage["by_case"]), {"48"})


if __name__ == "__main__":
    unittest.main()
