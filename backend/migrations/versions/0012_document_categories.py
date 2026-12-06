"""资料库分类表：document_categories，空分类也保留（资料库改版 PRD D15 v0.5）；
operation_events 支持分类事件（新建、重命名、删除分类，不属于某个任务或文档）。

升级时把现有笔记用到的分类补进分类表，创建时间取该分类下最早一篇笔记的创建时间。
降级会删除分类表和分类事件；笔记上的分类文字不受影响，只是空分类不再存在。

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-05
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = '0012'
down_revision: str | None = '0011'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_EVENT_TYPES = (
    "'task_created', 'task_updated', 'task_deleted', "
    "'proposal_created', 'proposal_replaced', "
    "'proposal_expired', 'proposal_executed', 'proposal_cancelled', "
    "'proposal_conflicted', 'proposal_failed', 'proposal_deleted', "
    "'document_created', 'document_updated', 'document_deleted'"
)
CATEGORY_EVENT_TYPES = "'category_created', 'category_renamed', 'category_deleted'"
NEW_EVENT_TYPES = OLD_EVENT_TYPES + ", " + CATEGORY_EVENT_TYPES
OLD_TARGET = "(task_id IS NULL) <> (document_id IS NULL)"
NEW_TARGET = (
    OLD_TARGET + f" OR (event_type IN ({CATEGORY_EVENT_TYPES}) AND task_id IS NULL AND document_id IS NULL)"
)


def upgrade() -> None:
    op.create_table(
        "document_categories",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=30), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("char_length(btrim(name)) > 0", name="ck_document_categories_name_not_blank"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_document_categories_user_id"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "name", name="uq_document_categories_user_id_name"),
    )
    op.execute(
        "INSERT INTO document_categories (user_id, name, created_at) "
        "SELECT user_id, category, min(created_at) FROM documents "
        "WHERE category IS NOT NULL GROUP BY user_id, category ORDER BY min(created_at)"
    )

    op.drop_constraint("ck_operation_event_type", "operation_events", type_="check")
    op.create_check_constraint("ck_operation_event_type", "operation_events", f"event_type IN ({NEW_EVENT_TYPES})")
    op.drop_constraint("ck_operation_events_target", "operation_events", type_="check")
    op.create_check_constraint("ck_operation_events_target", "operation_events", NEW_TARGET)


def downgrade() -> None:
    op.execute(f"DELETE FROM operation_events WHERE event_type IN ({CATEGORY_EVENT_TYPES})")
    op.drop_constraint("ck_operation_events_target", "operation_events", type_="check")
    op.create_check_constraint("ck_operation_events_target", "operation_events", OLD_TARGET)
    op.drop_constraint("ck_operation_event_type", "operation_events", type_="check")
    op.create_check_constraint("ck_operation_event_type", "operation_events", f"event_type IN ({OLD_EVENT_TYPES})")

    op.drop_table("document_categories")
