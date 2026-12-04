"""第二层压缩的服务层流程（docs/spec/spec-context.md 4.8、4.12）：折叠、写回摘要、降级、用量。"""

import json
import unittest
from unittest.mock import patch

from sqlalchemy.orm import Session, sessionmaker

from backend.app.agent import agent_runner, summarizer
from backend.app.agent.llm import LLMResult, LLMUsage
from backend.app.db.isolated import create_user, isolated_engine
from backend.app.models.conversation import ConversationORM
from backend.app.models.request import ChatTurnORM
from backend.app.services import chat_service, chat_turn_service

# 小阈值：第 1 轮约 550 字（含任务 JSON），之后每轮约 210 字（答复 200 字）。第 3 轮开始时历史约 760 字，
# 超过 650，把第 1 轮折叠掉；第 4 轮开始时是摘要 + 两轮，约 580 字，不再折叠。
SMALL = {
    "tool_result_keep_chars": 800, "history_max_chars": 650, "history_keep_chars": 250,
    "keep_min_turns": 1, "summary_max_chars": 500, "summary_timeout_seconds": 5,
}
CREATE = {"id": "call_create", "type": "function", "function": {
    "name": "create_task", "arguments": json.dumps({"title": "复习索引", "start_at": "2030-01-02T09:00:00+08:00"}),
}}


def text(content: str, prompt_tokens: int = 100) -> LLMResult:
    return LLMResult(assistant_message={"role": "assistant", "content": content}, content=content,
                     inputTokens=prompt_tokens, outputTokens=10, cachedTokens=64)


class ContextServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.database = isolated_engine()
        self.engine = self.database.__enter__()
        self.user_id = create_user(self.engine, "alice")
        self.session_factory = sessionmaker(bind=self.engine)
        self.agent_calls: list[list[dict]] = []
        self.summary_inputs: list[list[dict]] = []
        self.patches = [
            patch.object(agent_runner, "SessionLocal", self.session_factory),
            patch.object(chat_service, "get_context_config", return_value=SMALL),
            patch.object(agent_runner, "ask_llm", side_effect=self.fake_agent),
            patch.object(summarizer, "ask_llm", side_effect=self.fake_summary),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self) -> None:
        for item in reversed(self.patches):
            item.stop()
        self.database.__exit__(None, None, None)

    async def fake_agent(self, messages, tools, **kwargs):
        self.agent_calls.append(list(messages))
        user = messages[-1]["content"] if messages[-1]["role"] == "user" else None
        if user == "建一个复习索引的任务":
            return LLMResult(assistant_message={"role": "assistant", "tool_calls": [CREATE]}, tool_calls=[CREATE],
                             inputTokens=100, outputTokens=10, cachedTokens=64)
        return text("答" * 200)

    async def fake_summary(self, messages, tools, *, thinking):
        self.assertIsNone(tools)
        self.assertFalse(thinking)
        self.summary_inputs.append(messages)
        return text("用户在准备数据库考试，要求新任务优先级为高。", prompt_tokens=50)

    async def say(self, conversation_id: str | None, user_text: str) -> tuple[str, str]:
        return await chat_service.send_message(
            user_text, conversation_id, user_id=self.user_id, session_factory=self.session_factory,
        )

    def conversation(self, conversation_id: str) -> ConversationORM:
        with Session(self.engine) as session:
            return session.get(ConversationORM, conversation_id)

    def turns(self, conversation_id: str) -> dict[str, ChatTurnORM]:
        """按用户原话取各轮（同一秒内创建的轮次无法按时间排序）。"""
        with Session(self.engine) as session:
            return {t.user_text: t for t in session.query(ChatTurnORM).filter_by(conversation_id=conversation_id)}

    async def test_fold_writes_summary_and_next_request_starts_with_it(self) -> None:
        conversation_id, _ = await self.say(None, "建一个复习索引的任务")
        await self.say(conversation_id, "第二句")
        self.assertEqual(self.summary_inputs, [])  # 只有一轮已完成时不折叠（keep_min_turns）
        await self.say(conversation_id, "第三句")

        conversation = self.conversation(conversation_id)
        self.assertEqual(conversation.summary_until, 4)  # 第 1 轮：user、assistant(tool_calls)、tool、assistant
        self.assertEqual(conversation.summary_progress, "用户在准备数据库考试，要求新任务优先级为高。")
        self.assertEqual([(o["kind"], o["title"], o["notes"]) for o in conversation.summary_objects],
                         [("task", "复习索引", ["本会话创建"])])
        # 摘要的输入里有第 1 轮，没有第 2 轮
        rendered = self.summary_inputs[0][1]["content"]
        self.assertIn("用户：建一个复习索引的任务", rendered)
        self.assertNotIn("第二句", rendered)

        third = self.agent_calls[-1]
        self.assertEqual(third[0]["content"], agent_runner.STATIC_RULES)
        self.assertTrue(third[1]["content"].startswith("以下是较早对话的整理"))
        self.assertIn("任务 #1「复习索引」：本会话创建", third[1]["content"])
        self.assertEqual(third[2], {"role": "user", "content": "第二句"})  # 第 1 轮不再原样出现

        # 第 4 轮：摘要不变时前缀稳定，没有再折叠
        await self.say(conversation_id, "第四句")
        self.assertEqual(len(self.summary_inputs), 1)
        self.assertEqual(self.agent_calls[-1][:2], third[:2])

        turns = self.turns(conversation_id)
        third_turn = turns["第三句"]
        self.assertEqual((third_turn.compacted, third_turn.compaction_degraded, third_turn.llm_calls),
                         (True, False, 2))  # 折叠那一轮：摘要 1 次 + Agent 1 次
        self.assertFalse(turns["第四句"].compacted)

    async def test_summary_failure_degrades_without_failing_the_turn(self) -> None:
        conversation_id, _ = await self.say(None, "建一个复习索引的任务")
        await self.say(conversation_id, "第二句")
        events = []

        async def on_event(name, data):
            events.append(name)

        with patch.object(summarizer, "ask_llm", side_effect=TimeoutError):
            turn = await chat_service.begin_turn("第三句", conversation_id, user_id=self.user_id,
                                                 session_factory=self.session_factory)
            answer = await chat_service.run_turn(turn, "第三句", user_id=self.user_id,
                                                 session_factory=self.session_factory, on_event=on_event)
        self.assertEqual(answer, "答" * 200)
        self.assertEqual(events[0], "compacting")
        self.assertEqual(self.conversation(conversation_id).summary_until, 0)  # 降级不写回
        view = self.agent_calls[-1][1]["content"]
        self.assertIn("最近的 1 轮对话未能整理，已省略", view)
        self.assertIn("任务 #1「复习索引」", view)  # 对象清单由规则生成，降级也有
        with Session(self.engine) as session:
            stored = session.get(ChatTurnORM, turn.request_id)
            self.assertEqual((stored.compacted, stored.compaction_degraded), (True, True))

        # 下一轮再次尝试并成功
        await self.say(conversation_id, "第四句")
        self.assertGreater(self.conversation(conversation_id).summary_until, 0)

    async def test_invalid_summary_output_also_degrades(self) -> None:
        conversation_id, _ = await self.say(None, "建一个复习索引的任务")
        await self.say(conversation_id, "第二句")
        with patch.object(summarizer, "ask_llm", return_value=text("   ")):
            await self.say(conversation_id, "第三句")
        self.assertEqual(self.conversation(conversation_id).summary_until, 0)
        self.assertTrue(self.turns(conversation_id)["第三句"].compaction_degraded)

    async def test_usage_is_written_and_accumulated_on_retry(self) -> None:
        conversation_id, _ = await self.say(None, "第一句")
        with Session(self.engine) as session:
            stored = session.query(ChatTurnORM).filter_by(conversation_id=conversation_id).one()
            self.assertEqual((stored.prompt_tokens, stored.cached_tokens, stored.completion_tokens, stored.llm_calls),
                             (100, 64, 10, 1))
            self.assertFalse(stored.compacted)

        turn = ChatTurnORM(prompt_tokens=100, cached_tokens=None, completion_tokens=10, llm_calls=1)
        usage = LLMUsage()
        usage.add(text("x", prompt_tokens=30))
        usage.add(LLMResult(assistant_message={"role": "assistant", "content": ""}))
        chat_turn_service.add_usage(turn, usage)
        self.assertEqual((turn.prompt_tokens, turn.cached_tokens, turn.completion_tokens, turn.llm_calls),
                         (130, 64, 20, 3))


if __name__ == "__main__":
    unittest.main()
