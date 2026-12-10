"""同一用户的待办开始时间不能相同：tasks 上的部分唯一索引 uq_tasks_user_id_todo_start_at。

原来只有"开始时间 + 时长"形成的时间段参与冲突检查（排他约束 ex_tasks_no_overlap），
只有开始时间、没有时长的任务即使开始时间相同也能创建。

升级前先检查现有数据：已有开始时间相同的待办时中止升级并列出这些任务，
需要先手动改期或完成其中一个再升级，不自动改动用户数据。

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = '0013'
down_revision: str | None = '0012'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WHERE = "status = 'todo' AND start_at IS NOT NULL"


def upgrade() -> None:
    duplicates = op.get_bind().execute(sa.text(
        f"SELECT user_id, start_at, array_agg(id ORDER BY id) FROM tasks WHERE {WHERE} "
        "GROUP BY user_id, start_at HAVING count(*) > 1 ORDER BY user_id, start_at"
    )).all()
    if duplicates:
        lines = "\n".join(
            f"  user_id={user_id} start_at={start_at}（UTC）任务 {list(ids)}"
            for user_id, start_at, ids in duplicates
        )
        raise RuntimeError(f"以下待办开始时间相同，请先改期或完成其中一个再升级：\n{lines}")
    op.create_index(
        "uq_tasks_user_id_todo_start_at",
        "tasks",
        ["user_id", "start_at"],
        unique=True,
        postgresql_where=sa.text(WHERE),
    )


def downgrade() -> None:
    op.drop_index("uq_tasks_user_id_todo_start_at", table_name="tasks")
