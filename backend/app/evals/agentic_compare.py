"""Agentic Search 与单次检索的证据召回对比（离线，不调用模型）。

回答"让 Agent 迭代检索、多跳取证，比只检索一次多找到多少证据"：

- 证据：每个资料库场景作答需要的原文，用"文档标题 + 引文"标注，换算成所在小节（标题路径）。
- 单次检索（对照）：取 Agent 在这次运行里第一次 search_documents 的关键词，在该场景的预置笔记上
  重新检索一次（limit=8），看证据小节是否在结果里。关键词已经由模型提取和改写，所以对照组不弱，
  两边的差别只在后续的改写、展开阅读和多跳。
- Agentic（实验）：这次运行里实际出现在任一搜索结果或 read_document 结果中的小节（进入模型视野）；
  另统计"读到原文"（只算 read_document 返回的小节）。
- 不用"用户原话整句检索"作对照：检索按子串匹配，整句话不会命中任何片段，比较没有意义。

数据取已有测评报告里的实际工具调用，可以传多份报告合并统计：

    python -m backend.app.evals.agentic_compare backend/evals/results/all-<提交>.json [...]
"""

import json
import sys
from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.db.isolated import create_user, isolated_engine
from backend.app.evals import document_fixtures as docs
from backend.app.evals.grading import tool_calls
from backend.app.models.document import DocumentChunkORM, DocumentORM
from backend.app.schemas.document import DocumentCreate
from backend.app.services import document_service
from backend.app.services.document_search import normalize_queries, search_chunks

TOP_K = 8
BREAKDOWN = (docs.REDIS, "热点数据在过期瞬间")
RETRO_CAUSE = (docs.RETRO, "热点 key 过期")
# 需要从笔记里取证作答的场景。不含：34、38（应当找不到）、39（不该检索）、45（受阅读量上限约束）。
EVIDENCE: dict[str, list[tuple[str, str]]] = {
    "31": [BREAKDOWN],
    "32": [BREAKDOWN],
    "33": [(docs.REDIS, "RDB 是某一时刻的内存快照"), (docs.OPS, "appendfsync 设为 everysec")],
    "35": [(docs.LOCK_REVIEW, "最终决定不用看门狗")],
    "36": [(docs.WEEKLY, "峰值 QPS 到 3200")],
    "37": [(docs.STUDY_PLAN, "复习 Redis 持久化")],
    "40": [RETRO_CAUSE, BREAKDOWN],
    "41": [(docs.RETRO, "处理方法见"), BREAKDOWN],
    "42": [RETRO_CAUSE],
    "43": [
        (docs.LOCK_REVIEW, "库存扣减需要分布式锁"), (docs.REDIS, "SET key value NX PX 30000"),
        (docs.ZOOKEEPER, "临时顺序节点实现分布式锁"), (docs.ARCHITECTURE, "涉及分布式锁的使用场景之一"),
    ],
    "44": [(docs.DEPLOY, "nginx 转发到两台 api")],
    "46": [BREAKDOWN],
    "47": [RETRO_CAUSE, BREAKDOWN],
}
# 第二跳要先读到第一跳的线索才知道搜什么。
MULTI_HOP = {"40", "41", "47"}
METHODS = ("单次检索", "Agentic 进入视野", "Agentic 读到原文")

Section = tuple[str, tuple[str, ...]]


def seed(engine, case_id: str) -> int:
    user_id = create_user(engine, f"compare_{case_id}")
    for title, content in docs.CASE_DOCUMENTS[case_id].items():
        with Session(engine) as session:
            document_service.create_document(session, DocumentCreate(title=title, content=content), user_id=user_id)
    return user_id


def evidence_sections(session: Session, user_id: int, items: list[tuple[str, str]]) -> list[Section]:
    """引文所在的小节；引文在预置笔记里找不到时报错（标注写错了）。"""
    sections = []
    for title, quote in items:
        paths = [
            tuple(path) for path, content in session.execute(
                select(DocumentChunkORM.heading_path, DocumentChunkORM.content)
                .join(DocumentORM, DocumentORM.id == DocumentChunkORM.document_id)
                .where(DocumentORM.user_id == user_id, DocumentORM.title == title)
            ) if quote in content
        ]
        if not paths:
            raise ValueError(f"《{title}》里没有引文：{quote}")
        sections.append((title, paths[0]))
    return sections


def single_search(session: Session, user_id: int, queries: list[str]) -> set[Section]:
    try:
        normalized = normalize_queries(queries)
    except ValueError:
        return set()
    return {(hit.title, tuple(hit.heading_path)) for hit in search_chunks(session, normalized, user_id=user_id, limit=TOP_K)}


def agentic_sections(result: dict) -> tuple[set[Section], set[Section]]:
    """（进入视野的小节，读到原文的小节）。"""
    seen: set[Section] = set()
    read: set[Section] = set()
    for call in tool_calls(result):
        output = call["result"]
        if not isinstance(output, dict) or output.get("ok") is False:
            continue
        if call["name"] == "search_documents":
            seen |= {(hit["title"], tuple(hit["heading_path"])) for hit in output.get("hits") or []}
        elif call["name"] == "read_document":
            title = (output.get("document") or {}).get("title")
            read |= {(title, tuple(chunk["heading_path"])) for chunk in output.get("chunks") or []}
    return seen | read, read


def first_queries(result: dict) -> list[str]:
    return next((
        list(call["arguments"].get("queries") or [])
        for call in tool_calls(result) if call["name"] == "search_documents"
    ), [])


def ratio(hit: int, total: int) -> dict:
    return {"hit": hit, "total": total, "rate": round(hit / total, 4) if total else None}


def compare(results: list[dict]) -> dict:
    """results 是测评报告里的运行记录（其他场景自动跳过）。"""
    runs: dict[str, list[dict]] = defaultdict(list)
    for result in results:
        if result["case_id"] in EVIDENCE:
            runs[result["case_id"]].append(result)

    evidence = defaultdict(lambda: defaultdict(lambda: [0, 0]))  # 分组 -> 方法 -> [命中, 证据数]
    complete = defaultdict(lambda: [0, 0])  # 方法 -> [全部证据都命中的运行, 运行数]
    rows = []
    for case_id in sorted(runs):
        with isolated_engine() as engine:
            user_id = seed(engine, case_id)
            with Session(engine) as session:
                sections = evidence_sections(session, user_id, EVIDENCE[case_id])
                for result in runs[case_id]:
                    queries = first_queries(result)
                    found = dict(zip(METHODS, (single_search(session, user_id, queries), *agentic_sections(result))))
                    hits = {method: sum(section in found[method] for section in sections) for method in METHODS}
                    for method, hit in hits.items():
                        for group in ("全部", "多跳" if case_id in MULTI_HOP else "单跳"):
                            evidence[group][method][0] += hit
                            evidence[group][method][1] += len(sections)
                        complete[method][0] += hit == len(sections)
                        complete[method][1] += 1
                    rows.append({"case_id": case_id, "first_queries": queries, "evidence": len(sections), "hits": hits})

    return {
        "cases": sorted(runs),
        "runs": len(rows),
        "evidence_recall": {
            group: {method: ratio(*counts) for method, counts in methods.items()}
            for group, methods in evidence.items()
        },
        "all_evidence_found": {method: ratio(*counts) for method, counts in complete.items()},
        "rows": rows,
    }


def main(paths: list[str]) -> None:
    if not paths:
        raise SystemExit("用法：python -m backend.app.evals.agentic_compare <测评报告.json> [...]")
    results = [result for path in paths for result in json.load(open(path, encoding="utf-8"))["results"]]
    report = compare(results)
    for row in report["rows"]:
        hits = " / ".join(f"{row['hits'][method]}" for method in METHODS)
        print(f"{row['case_id']}  证据 {row['evidence']}  命中（{' / '.join(METHODS)}）{hits}  首次关键词 {row['first_queries']}")
    print(f"\n{len(report['cases'])} 个场景，{report['runs']} 次运行")
    for group, methods in report["evidence_recall"].items():
        print(f"证据召回（{group}）：" + "；".join(
            f"{method} {value['hit']}/{value['total']} = {value['rate']:.1%}" for method, value in methods.items()
        ))
    print("全部证据都找到的运行：" + "；".join(
        f"{method} {value['hit']}/{value['total']} = {value['rate']:.1%}"
        for method, value in report["all_evidence_found"].items()
    ))


if __name__ == "__main__":
    main(sys.argv[1:])
