from fastapi import APIRouter, Query

from backend.app.api.deps import CurrentUserId, DbSession
from backend.app.schemas.operation_event import AuditEventPageRead, AuditSummaryRead, OperationEventRead
from backend.app.services import audit_service
from backend.app.services.audit_service import EventCategory


router = APIRouter(prefix="/audit", tags=["Audit"])


@router.get("/events/page", response_model=AuditEventPageRead)
def page_events(
    session: DbSession,
    user_id: CurrentUserId,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    anchor_id: int | None = Query(default=None, gt=0),
    task_id: int | None = Query(default=None, gt=0),
    document_id: int | None = Query(default=None, gt=0),
    action_id: int | None = Query(default=None, gt=0),
    request_id: str | None = Query(default=None, max_length=36),
    since: int | None = Query(default=None, ge=0),
    category: EventCategory = "all",
    grouped: bool = Query(default=False, description="按编辑会话 / 批量操作合并成一行（留痕页用）"),
) -> AuditEventPageRead:
    return audit_service.page_events(
        session, user_id=user_id, page=page, page_size=page_size,
        task_id=task_id, document_id=document_id, action_id=action_id, request_id=request_id,
        since=since, category=category, anchor_id=anchor_id, grouped=grouped,
    )


@router.get("/events", response_model=list[OperationEventRead])
def list_events(
    session: DbSession,
    user_id: CurrentUserId,
    task_id: int | None = Query(default=None, gt=0),
    document_id: int | None = Query(default=None, gt=0),
    action_id: int | None = Query(default=None, gt=0),
    before_id: int | None = Query(default=None, gt=0),
    request_id: str | None = Query(default=None, max_length=36),
    since: int | None = Query(default=None, ge=0),
    category: EventCategory = "all",
    group_key: str | None = Query(default=None, max_length=36, description="展开一组合并显示的事件"),
    limit: int = Query(default=50, ge=1, le=100),
) -> list[OperationEventRead]:
    return audit_service.list_events(
        session, user_id=user_id, task_id=task_id, document_id=document_id, action_id=action_id,
        before_id=before_id, request_id=request_id,
        since=since, category=category, group_key=group_key, limit=limit,
    )


@router.get("/summary", response_model=AuditSummaryRead)
def get_summary(
    session: DbSession,
    user_id: CurrentUserId,
    since: int | None = Query(default=None, ge=0),
) -> AuditSummaryRead:
    return audit_service.summary(session, user_id=user_id, since=since)
