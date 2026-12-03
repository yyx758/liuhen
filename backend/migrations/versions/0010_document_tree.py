"""资料库编辑体验改版：documents.parent_id（子笔记）、operation_events.group_key（留痕合并显示）。

只加列、约束和索引，已有数据的两列都为空；降级会丢掉父子关系和分组键。

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-02
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = '0010'
down_revision: str | None = '0009'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("documents", sa.Column("parent_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_documents_parent_id", "documents", "documents", ["parent_id"], ["id"], ondelete="SET NULL"
    )
    op.create_check_constraint("ck_documents_parent_not_self", "documents", "parent_id IS NULL OR parent_id <> id")
    op.create_index("ix_documents_user_id_parent_id", "documents", ["user_id", "parent_id"])

    op.add_column("operation_events", sa.Column("group_key", sa.String(length=36), nullable=True))
    op.create_index("ix_operation_events_user_id_group_key", "operation_events", ["user_id", "group_key"])


def downgrade() -> None:
    op.drop_index("ix_operation_events_user_id_group_key", table_name="operation_events")
    op.drop_column("operation_events", "group_key")

    op.drop_index("ix_documents_user_id_parent_id", table_name="documents")
    op.drop_constraint("ck_documents_parent_not_self", "documents", type_="check")
    op.drop_constraint("fk_documents_parent_id", "documents", type_="foreignkey")
    op.drop_column("documents", "parent_id")
