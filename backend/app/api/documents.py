"""资料库接口（spec 2.8）。

静态路径（/search、/categories、/categories/rename、/tree、/images）必须声明在 /{document_id} 之前：FastAPI 按声明顺序匹配，
"/documents/search" 如果先匹配到 /{document_id}，会因为 "search" 不是整数直接返回 422。
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status

from backend.app.api.deps import CurrentUserId, DbSession
from backend.app.config.settings import IMAGE_MAX_BYTES
from backend.app.schemas.document import (
    CategoryCreate,
    CategoryRead,
    CategoryRename,
    DocumentChanges,
    DocumentCreate,
    DocumentRead,
    DocumentSearchGroup,
    DocumentSummary,
    DocumentTreeItem,
    DocumentUpdate,
    ImageRead,
)
from backend.app.services import document_service, image_service
from backend.app.services.document_search import normalize_queries, search_chunks

router = APIRouter(prefix="/documents", tags=["Documents"])

_TOO_LARGE = f"图片不能超过 {IMAGE_MAX_BYTES // (1024 * 1024)} MB"


async def read_image_body(request: Request) -> bytes:
    """读取图片原始字节，超过上限立即返回 413，不把超大请求整个读进内存。"""
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > IMAGE_MAX_BYTES:
        raise HTTPException(413, _TOO_LARGE)
    body = bytearray()
    async for part in request.stream():
        body += part
        if len(body) > IMAGE_MAX_BYTES:
            raise HTTPException(413, _TOO_LARGE)
    return bytes(body)


@router.get("/search", response_model=list[DocumentSearchGroup])
def search_documents(
    session: DbSession,
    user_id: CurrentUserId,
    q: str = Query(min_length=1, max_length=200, description="关键词，多个用空格分隔"),
    category: str | None = Query(default=None, max_length=30),
    limit: int = Query(default=20, ge=1, le=50),
) -> list[DocumentSearchGroup]:
    try:
        queries = normalize_queries(q.split())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    hits = search_chunks(session, queries, user_id=user_id, category=category, limit=limit)
    summaries = document_service.get_summaries(session, [hit.document_id for hit in hits], user_id=user_id)
    groups: dict[int, DocumentSearchGroup] = {}
    for hit in hits:  # 保持文档第一次出现的顺序
        if hit.document_id not in groups:
            groups[hit.document_id] = DocumentSearchGroup(document=summaries[hit.document_id], hits=[])
        groups[hit.document_id].hits.append(hit)
    return list(groups.values())


@router.get("/categories", response_model=list[CategoryRead])
def list_categories(session: DbSession, user_id: CurrentUserId) -> list[CategoryRead]:
    """本人全部分类，含还没有笔记的空分类（资料库改版 PRD D15 v0.5）。"""
    return document_service.list_categories(session, user_id=user_id)


@router.post("/categories", response_model=CategoryRead, status_code=status.HTTP_201_CREATED)
def create_category(data: CategoryCreate, session: DbSession, user_id: CurrentUserId) -> CategoryRead:
    return document_service.create_category(session, data, user_id=user_id)


@router.delete("/categories", status_code=status.HTTP_204_NO_CONTENT)
def delete_category(
    session: DbSession,
    user_id: CurrentUserId,
    name: str = Query(min_length=1, max_length=30, description="分类名称"),
    documents: int = Query(ge=0, description="用户确认时看到的笔记数；与实际不一致时返回 409，不删除"),
) -> Response:
    """删除分类，连同分类下的全部笔记（含子笔记）。"""
    document_service.delete_category(session, name.strip(), documents, user_id=user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/categories/rename", response_model=DocumentChanges)
def rename_category(data: CategoryRename, session: DbSession, user_id: CurrentUserId) -> DocumentChanges:
    return document_service.rename_category(session, data, user_id=user_id)


@router.get("/tree", response_model=list[DocumentTreeItem])
def list_tree(session: DbSession, user_id: CurrentUserId) -> list[DocumentTreeItem]:
    return document_service.list_tree(session, user_id=user_id)


@router.post("/images", response_model=ImageRead, status_code=status.HTTP_201_CREATED)
def upload_image(
    session: DbSession,
    user_id: CurrentUserId,
    data: bytes = Depends(read_image_body),
    name: str | None = Query(default=None, max_length=255, description="原文件名"),
) -> ImageRead:
    # 路由是同步函数，在线程池里执行；请求体已由上面的 async 依赖在事件循环里读好。
    return image_service.upload_image(session, data, name, user_id=user_id)


@router.get("/images/{public_id}", response_class=Response)
def get_image(public_id: str, session: DbSession, user_id: CurrentUserId) -> Response:
    data, content_type = image_service.get_image(session, public_id, user_id=user_id)
    return Response(content=data, media_type=content_type, headers={
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
        # 同一个图片 ID 的内容不会改变；private 表示只允许浏览器缓存，不允许共享缓存。
        "Cache-Control": "private, max-age=31536000, immutable",
    })


@router.post("", response_model=DocumentSummary, status_code=status.HTTP_201_CREATED)
def create_document(
    data: DocumentCreate,
    session: DbSession,
    user_id: CurrentUserId,
    idempotency_key: UUID = Header(alias="Idempotency-Key"),
    edit_session: UUID | None = Header(default=None, alias="X-Edit-Session"),
) -> DocumentSummary:
    return document_service.create_document(
        session, data, str(idempotency_key), user_id=user_id, edit_session=_session_key(edit_session),
    )


@router.get("/{document_id}", response_model=DocumentRead)
def get_document(document_id: int, session: DbSession, user_id: CurrentUserId) -> DocumentRead:
    return document_service.get_document(session, document_id, user_id=user_id)


@router.patch("/{document_id}", response_model=DocumentRead)
def update_document(
    document_id: int,
    data: DocumentUpdate,
    session: DbSession,
    user_id: CurrentUserId,
    expected_version: int = Header(alias="If-Match", gt=0),
    edit_session: UUID | None = Header(default=None, alias="X-Edit-Session"),
) -> DocumentRead:
    return document_service.update_document(
        session, document_id, data, expected_version, user_id=user_id, edit_session=_session_key(edit_session),
    )


@router.delete("/{document_id}", response_model=DocumentChanges)
def delete_document(
    document_id: int,
    session: DbSession,
    user_id: CurrentUserId,
    expected_version: int = Header(alias="If-Match", gt=0),
) -> DocumentChanges:
    """返回上移一级的子笔记（spec-library-editor 1.4），不再是 204。"""
    return document_service.delete_document(session, document_id, expected_version, user_id=user_id)


def _session_key(edit_session: UUID | None) -> str | None:
    """编辑会话 ID 只用于审计合并显示，不参与权限判断（资料库改版 PRD 第 9 节）。"""
    return str(edit_session) if edit_session is not None else None
