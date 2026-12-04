"""会话和逐条消息的持久化模型。"""

from sqlalchemy import CheckConstraint, ForeignKey, JSON, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.db.base import Base


class ConversationORM(Base):
    __tablename__ = "conversations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    created_at: Mapped[int] = mapped_column(nullable=False)
    updated_at: Mapped[int] = mapped_column(nullable=False)
    # 已保存的消息数，也是追加消息时使用的乐观并发版本。
    message_count: Mapped[int] = mapped_column(default=0, nullable=False)
    # 较早对话的摘要（docs/prd/prd-context.md D10、D11）：position < summary_until 的消息已折叠进摘要。
    # 对象清单由程序从工具结果提取，进展由模型整理；两者都不含任务和提案的当前状态。
    summary_objects: Mapped[list | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    summary_progress: Mapped[str | None] = mapped_column(nullable=True)
    summary_until: Mapped[int] = mapped_column(default=0, server_default="0", nullable=False)


class ConversationMessageORM(Base):
    __tablename__ = "conversation_messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    conversation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("conversations.id"), nullable=False
    )
    position: Mapped[int] = mapped_column(nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    # 保存可再次发给模型的消息结构，包括 tool_calls / tool_call_id。
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[int] = mapped_column(nullable=False)

    __table_args__ = (
        UniqueConstraint("conversation_id", "position", name="uq_conversation_position"),
        CheckConstraint("role IN ('user', 'assistant', 'tool')", name="ck_conversation_message_role"),
    )
