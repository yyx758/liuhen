from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class AuditGroupRead(BaseModel):
    """按组分页时，一组事件的汇总（spec-library-editor 1.6）；所在的 OperationEventRead 代表这一组：移动笔记取被移动的那篇（组内最早），其余取组内最新一条。"""

    key: str
    size: int = Field(description="组内事件数")
    first_at: datetime = Field(description="组内最早一条的时间")
    document_count: int = Field(description="涉及几篇笔记")
    operation: str | None = Field(description="move / reparent_on_delete / rename_category；编辑会话为空")
    has_created: bool = Field(description="组内有 document_created（新建后接着编辑）")
    before: dict | None = Field(description="组内最早一条的 details.before")
    changed: list[str] = Field(description="组内各条 changed 的并集")


class OperationEventRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: int
    event_type: str
    task_id: int | None
    document_id: int | None = None
    action_id: int | None
    request_id: str | None
    conversation_id: str | None
    tool_call_id: str | None
    from_status: str | None
    to_status: str | None
    reason: str | None
    details: dict | None
    created_at: datetime
    subject_title: str | None = None
    group_key: str | None = None
    group: AuditGroupRead | None = None


class AuditSummaryRead(BaseModel):
    total: int
    proposals: int
    executed: int
    cancelled: int
    expired: int
    failures: int
    requests: int


class AuditEventPageRead(BaseModel):
    items: list[OperationEventRead]
    page: int
    page_size: int
    total: int
    total_pages: int
    anchor_id: int | None
