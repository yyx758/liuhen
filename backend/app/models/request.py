"""Durable request state for chat turns and direct task creation."""

from sqlalchemy import JSON, Boolean, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.db.base import Base
from backend.app.models.conversation import ConversationORM  # registers FK target


class ChatTurnORM(Base):
    __tablename__ = "chat_turns"

    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    # request_id 由客户端生成且全局唯一；命中别人的记录时必须拒绝，不能回放内容。
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    conversation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("conversations.id"), nullable=False
    )
    user_text: Mapped[str] = mapped_column(nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    # NULL after completion; UNIQUE permits only one unfinished turn per conversation.
    active_conversation_id: Mapped[str | None] = mapped_column(
        String(36), nullable=True, unique=True
    )
    owner_token: Mapped[str | None] = mapped_column(String(36), nullable=True)
    lease_until: Mapped[int | None] = mapped_column(nullable=True)
    base_message_count: Mapped[int] = mapped_column(nullable=False)
    messages: Mapped[list] = mapped_column(JSON, nullable=False)
    answer: Mapped[str | None] = mapped_column(nullable=True)
    # 本轮回复的来源定位卡片（PRD D19）；旧数据为空，读取时按空列表处理。
    sources: Mapped[list | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    # UTC Unix 时间戳（秒）；用于按用户统计每日对话轮数。
    created_at: Mapped[int] = mapped_column(nullable=False)
    # 本轮模型调用的用量合计（docs/prd/prd-context.md D14），包含摘要调用；服务未报告时为空。
    # 中断后重试时累加；中断前那次尝试的用量没有写入，所以是下限。
    prompt_tokens: Mapped[int | None] = mapped_column(nullable=True)
    cached_tokens: Mapped[int | None] = mapped_column(nullable=True)
    completion_tokens: Mapped[int | None] = mapped_column(nullable=True)
    llm_calls: Mapped[int | None] = mapped_column(nullable=True)
    # 本轮开始时是否把较早的轮次折叠进摘要，以及摘要是否失败而降级（D12、D13）。
    compacted: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    compaction_degraded: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )

    __table_args__ = (
        Index("ix_chat_turns_user_id_created_at", "user_id", "created_at"),
    )


class DeletedChatRequestORM(Base):
    """Minimal replay guard after the chat turn and its content are removed."""
    __tablename__ = "deleted_chat_requests"

    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    deleted_at: Mapped[int] = mapped_column(nullable=False)
    # 被删除的那一轮对话的创建时间。删除会话会删掉 chat_turns，
    # 每日用量要把这里也算上，否则删掉会话就能绕过上限。
    turn_created_at: Mapped[int] = mapped_column(nullable=False)

    __table_args__ = (
        Index("ix_deleted_chat_requests_user_id_turn_created_at", "user_id", "turn_created_at"),
    )


class DocumentCreateRequestORM(Base):
    """POST /documents 的 Idempotency-Key；只存结果元数据，不重复存正文。"""
    __tablename__ = "document_create_requests"

    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    result_snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[int] = mapped_column(nullable=False)


class TaskCreateRequestORM(Base):
    __tablename__ = "task_create_requests"

    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    result_snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[int] = mapped_column(nullable=False)
