"""按 conversation_id 串起数据库历史和一轮 Agent 对话。"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from uuid import uuid4

import httpx
from sqlalchemy.orm import Session

from backend.app.agent import context, summarizer
from backend.app.agent.agent_runner import run_agent_loop
from backend.app.agent.llm import LLMUsage
from backend.app.config.env import get_context_config
from backend.app.db.session import SessionLocal
from backend.app.schemas.conversation import ConversationRead
from backend.app.services import conversation_service, chat_turn_service

logger = logging.getLogger(__name__)

# 摘要调用的这些失败都降级处理，不让本轮失败（PRD D13）：超时、网络或接口错误、
# 输出不合格（ValueError）、流式响应中途断开（StreamAccumulator 抛 RuntimeError）。
SUMMARY_FAILURES = (TimeoutError, httpx.HTTPError, ValueError, RuntimeError)


def load_conversation(
    conversation_id: str,
    session_factory: Callable[[], Session],
) -> ConversationRead:
    with session_factory() as session:
        return conversation_service.load_history(session, conversation_id)


async def send_message(
    user_text: str,
    conversation_id: str | None = None,
    request_id: str | None = None,
    *,
    user_id: int,
    session_factory: Callable[[], Session] | None = None,
    evaluation_now: datetime | None = None,
    usage: LLMUsage | None = None,
) -> tuple[str, str]:
    """返回 (conversation_id, 本轮回复)；每步结果先持久化再继续。usage 用于测评记录模型用量。"""
    turn = await begin_turn(
        user_text, conversation_id, request_id,
        user_id=user_id, session_factory=session_factory,
    )
    if turn.answer is not None:
        return turn.conversation_id, turn.answer
    answer = await run_turn(
        turn, user_text,
        user_id=user_id, session_factory=session_factory, evaluation_now=evaluation_now, usage=usage,
    )
    return turn.conversation_id, answer


async def begin_turn(
    user_text: str,
    conversation_id: str | None = None,
    request_id: str | None = None,
    *,
    user_id: int,
    session_factory: Callable[[], Session] | None = None,
) -> chat_turn_service.TurnState:
    """取得本轮处理权；已完成的请求直接带回 answer。

    校验、额度、会话归属等错误都在这里抛出，流式接口借此在发出响应头之前返回 HTTP 错误。
    """
    if not user_text.strip():
        raise ValueError("用户消息不能为空")
    factory = session_factory or SessionLocal
    return await asyncio.to_thread(
        chat_turn_service.acquire_turn,
        request_id or str(uuid4()), user_text, conversation_id, factory, user_id=user_id,
    )


@dataclass
class HistoryView:
    messages: list[dict]
    compacted: bool = False
    degraded: bool = False


async def prepare_history(
    turn: chat_turn_service.TurnState,
    conversation: ConversationRead,
    *,
    factory: Callable[[], Session],
    on_event: Callable[[str, dict], Awaitable[None]] | None,
    usage: LLMUsage | None,
) -> HistoryView:
    """拼出发给模型的历史（docs/prd/prd-context.md 5.1）。

    第一层：已完成轮次的长工具结果换成占位（D4）。第二层：历史超过上限时把最早的轮次
    折叠进摘要并写回数据库（D6、D10–D12）；摘要失败时本轮降级为省略这些轮次，不写回（D13）。
    数据库里的消息不变；run_agent_loop 对返回列表的追加也只影响这个视图。
    """
    config = get_context_config()
    keep_chars = config["tool_result_keep_chars"]
    summary = context.stored_summary(
        conversation.summary_objects, conversation.summary_progress, conversation.summary_until
    )
    turns = context.split_turns(conversation.to_llm_history()[conversation.summary_until:])
    fold = context.plan_fold(summary, turns, config)
    if not fold:
        return HistoryView(context.build_view(summary, turns, keep_chars=keep_chars))

    folded, turns = turns[:fold], turns[fold:]
    objects = context.merge_objects(summary["objects"] if summary else [], context.extract_objects(folded))
    old_progress = summary["progress"] if summary else None
    if on_event is not None:
        await on_event("compacting", {})
    try:
        progress = await asyncio.wait_for(
            summarizer.summarize(
                old_progress, [context.compact_turn(t, keep_chars=keep_chars) for t in folded],
                max_chars=config["summary_max_chars"], usage=usage,
            ),
            timeout=config["summary_timeout_seconds"],
        )
    except SUMMARY_FAILURES as exc:
        logger.warning("会话摘要失败，本轮降级 request_id=%s: %r", turn.request_id, exc)
        degraded = {"objects": objects, "progress": old_progress, "omitted_turns": fold}
        return HistoryView(context.build_view(degraded, turns, keep_chars=keep_chars), True, True)

    await asyncio.to_thread(
        chat_turn_service.save_summary,
        turn.request_id, turn.owner_token,
        expected_until=conversation.summary_until,
        objects=objects, progress=progress,
        until=conversation.summary_until + sum(len(t) for t in folded),
        session_factory=factory,
    )
    summary = {"objects": objects, "progress": progress, "omitted_turns": 0}
    return HistoryView(context.build_view(summary, turns, keep_chars=keep_chars), compacted=True)


async def run_turn(
    turn: chat_turn_service.TurnState,
    user_text: str,
    *,
    user_id: int,
    session_factory: Callable[[], Session] | None = None,
    evaluation_now: datetime | None = None,
    on_event: Callable[[str, dict], Awaitable[None]] | None = None,
    usage: LLMUsage | None = None,
) -> str:
    """执行 begin_turn 取得的一轮对话并持久化，返回最终回复；完成后 turn.answer、turn.sources 已写回。"""
    factory = session_factory or SessionLocal
    request_id = turn.request_id
    # 线上调用方不传 usage：这里自己记，完成时写进 chat_turns（PRD D14）。
    usage = usage if usage is not None else LLMUsage()
    try:
        conversation = await asyncio.to_thread(load_conversation, turn.conversation_id, factory)
        view = await prepare_history(turn, conversation, factory=factory, on_event=on_event, usage=usage)

        async def persist_message(message):
            await asyncio.to_thread(
                chat_turn_service.append_message,
                request_id, turn.owner_token, message, factory,
            )

        async def durable_tool(registry, name, arguments, call_id):
            return await asyncio.to_thread(
                chat_turn_service.execute_tool,
                request_id, turn.owner_token, registry, name, arguments, call_id, factory,
            )

        answer = await run_agent_loop(
            user_text, view.messages,
            resume_messages=turn.messages,
            persist_message=persist_message,
            durable_tool=durable_tool,
            evaluation_now=evaluation_now,
            on_event=on_event,
            usage=usage,
            user_id=user_id,
        )
        sources, cited_answer = await asyncio.to_thread(
            chat_turn_service.complete_turn,
            request_id, turn.owner_token, answer, factory,
            usage=usage, compacted=view.compacted, degraded=view.degraded,
        )
        turn.answer, turn.sources, turn.cited_answer = answer, sources, cited_answer
        return answer
    except Exception:
        await asyncio.to_thread(
            chat_turn_service.release_turn,
            request_id, turn.owner_token, factory,
        )
        raise
