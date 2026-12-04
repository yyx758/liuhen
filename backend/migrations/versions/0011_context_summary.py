"""对话上下文管理：conversations 的较早对话摘要、chat_turns 的模型用量与折叠标记。

只加列，已有会话没有摘要（summary_until 为 0），已有轮次的用量为空、折叠标记为 false；
降级会丢掉摘要和用量，会话消息本身不受影响（docs/prd/prd-context.md 第 7 节）。

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-04
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = '0011'
down_revision: str | None = '0010'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("conversations", sa.Column("summary_objects", sa.JSON(), nullable=True))
    op.add_column("conversations", sa.Column("summary_progress", sa.String(), nullable=True))
    op.add_column("conversations", sa.Column("summary_until", sa.Integer(), server_default="0", nullable=False))

    op.add_column("chat_turns", sa.Column("prompt_tokens", sa.Integer(), nullable=True))
    op.add_column("chat_turns", sa.Column("cached_tokens", sa.Integer(), nullable=True))
    op.add_column("chat_turns", sa.Column("completion_tokens", sa.Integer(), nullable=True))
    op.add_column("chat_turns", sa.Column("llm_calls", sa.Integer(), nullable=True))
    op.add_column("chat_turns", sa.Column("compacted", sa.Boolean(), server_default="false", nullable=False))
    op.add_column(
        "chat_turns", sa.Column("compaction_degraded", sa.Boolean(), server_default="false", nullable=False)
    )


def downgrade() -> None:
    for column in ("compaction_degraded", "compacted", "llm_calls", "completion_tokens", "cached_tokens", "prompt_tokens"):
        op.drop_column("chat_turns", column)
    for column in ("summary_until", "summary_progress", "summary_objects"):
        op.drop_column("conversations", column)
