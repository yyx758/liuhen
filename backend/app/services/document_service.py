"""文档的增删改查与互链解析（spec 2.3、2.5），子笔记与分类重命名（spec-library-editor 1.4、1.5），
以及分类的新建、删除（资料库改版 PRD D15 v0.5：空分类也保留；删除分类连同其中的笔记）。

服务层负责校验后的业务规则、事务和审计；数据库读写在 document_repository。
"""

import hashlib
import json
import re
from collections import defaultdict
from datetime import datetime
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from backend.app.config.clock import now_utc
from backend.app.config.settings import CATEGORY_MAX_PER_USER, DOCUMENT_MAX_DEPTH, DOCUMENT_MAX_PER_USER, USER_TIMEZONE
from backend.app.models.document import DocumentORM
from backend.app.models.request import DocumentCreateRequestORM
from backend.app.repositories import document_repository
from backend.app.repositories.document_repository import DocumentNode
from backend.app.schemas.document import (
    CategoryCreate,
    CategoryRead,
    CategoryRename,
    DocumentChanges,
    DocumentCreate,
    DocumentLinkRead,
    DocumentRead,
    DocumentSummary,
    DocumentTreeItem,
    DocumentUpdate,
    OutlineItem,
)
from backend.app.services import audit_service
from backend.app.services.document_chunker import split_markdown
from backend.app.services.document_markdown import DocLink, extract_doc_links, to_search_text

NOT_FOUND = "文档不存在"
STALE_VERSION = "文档已在别处修改，请刷新后再改"
NO_CHANGE = "修改前后没有变化"
PARENT_NOT_FOUND = "父笔记不存在"
CATEGORY_NOT_FOUND = "分类不存在"
EXCERPT_CHARS = 120

# 审计 details.operation：一次请求改到多篇笔记或改了结构时写入，留痕页据此合并显示。
OP_MOVE = "move"
OP_REPARENT_ON_DELETE = "reparent_on_delete"
OP_RENAME_CATEGORY = "rename_category"
OP_DELETE_CATEGORY = "delete_category"

# advisory lock 的第一个参数区分用途，避免不同业务的锁互相等待。
_LOCK_CREATE_KEY = 1  # 与任务创建共用"幂等键"这一类锁：键是全局唯一的 UUID，不会冲突
_LOCK_USER_DOCUMENTS = 2

_LINE_MARKERS = re.compile(r"^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?)+", re.MULTILINE)
_WHITESPACE = re.compile(r"\s+")


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _local(value: datetime) -> datetime:
    return value.astimezone(USER_TIMEZONE)


def excerpt(content: str) -> str:
    """列表卡片上的摘要：可读化、去掉标题和引用标记、压缩空白，取前 120 字。"""
    plain = _WHITESPACE.sub(" ", _LINE_MARKERS.sub("", to_search_text(content))).strip()
    return plain if len(plain) <= EXCERPT_CHARS else plain[:EXCERPT_CHARS] + "…"


def _meta(document: DocumentORM) -> dict:
    """审计与幂等回放用的元数据快照，不含正文（PRD D14）。"""
    return {
        "title": document.title,
        "category": document.category,
        "parent_id": document.parent_id,
        "content_chars": len(document.content),
        "content_hash": document.content_hash,
        "version": document.version,
    }


def to_tree_item(document: DocumentORM | DocumentNode) -> DocumentTreeItem:
    return DocumentTreeItem(
        id=document.id,
        title=document.title,
        category=document.category,
        parent_id=document.parent_id,
        version=document.version,
        created_at=_local(document.created_at),
        updated_at=_local(document.updated_at),
    )


def to_summary(document: DocumentORM) -> DocumentSummary:
    return DocumentSummary(
        id=document.id,
        title=document.title,
        category=document.category,
        parent_id=document.parent_id,
        excerpt=excerpt(document.content),
        content_chars=len(document.content),
        version=document.version,
        created_at=_local(document.created_at),
        updated_at=_local(document.updated_at),
    )


def _to_read(session: Session, document: DocumentORM) -> DocumentRead:
    outline = document_repository.get_outline(session, document.id, user_id=document.user_id)
    return DocumentRead(
        **to_summary(document).model_dump(),
        content=document.content,
        outline=[OutlineItem(section_seq=s.section_seq, heading_path=s.heading_path, chars=s.chars) for s in outline],
        links=resolve_links(session, extract_doc_links(document.content), user_id=document.user_id),
    )


# ---------- 查询 ----------

def get_document(session: Session, document_id: int, *, user_id: int) -> DocumentRead:
    document = document_repository.get_document(session, document_id, user_id=user_id)
    if document is None:
        raise HTTPException(404, NOT_FOUND)
    return _to_read(session, document)


def get_summaries(session: Session, document_ids: list[int], *, user_id: int) -> dict[int, DocumentSummary]:
    """批量取文档摘要（页面搜索按文档分组时用），只返回本人的文档。"""
    documents = document_repository.get_documents(session, document_ids, user_id=user_id)
    return {document.id: to_summary(document) for document in documents}


def list_tree(session: Session, *, user_id: int) -> list[DocumentTreeItem]:
    """左侧目录、首页、分类页共用的全部笔记元数据（spec-library-editor 1.7）。"""
    return [to_tree_item(node) for node in document_repository.list_tree(session, user_id=user_id)]


# ---------- 父子关系（spec-library-editor 1.4） ----------

class _Tree:
    """本人全部笔记的父子关系快照，在用户级咨询锁内读取，用来校验移动和找子孙。"""

    def __init__(self, nodes: list[DocumentNode]) -> None:
        self.nodes = {node.id: node for node in nodes}
        self.children: dict[int | None, list[int]] = defaultdict(list)
        for node in nodes:  # 已按创建顺序排列
            self.children[node.parent_id].append(node.id)

    def descendants(self, root: int) -> list[int]:
        """root 的全部子孙（不含 root），先序遍历。"""
        result: list[int] = []
        stack = list(reversed(self.children.get(root, [])))
        while stack:
            current = stack.pop()
            result.append(current)
            stack.extend(reversed(self.children.get(current, [])))
        return result

    def depth(self, node_id: int) -> int:
        """顶层为 1。数据本身不会成环，长度保护只是防御。"""
        depth, current = 1, self.nodes[node_id].parent_id
        while current is not None and current in self.nodes and depth <= len(self.nodes):
            depth += 1
            current = self.nodes[current].parent_id
        return depth

    def height(self, root: int) -> int:
        """以 root 为根的子树层数，没有子笔记为 1。"""
        children = self.children.get(root, [])
        return 1 + max((self.height(child) for child in children), default=0)


def _lock_user_documents(session: Session, user_id: int) -> None:
    """同一用户的新建与结构变更串行执行：不会超过篇数上限，两个并发移动也不会造出环。"""
    session.execute(
        text("SELECT pg_advisory_xact_lock(:kind, :user_id)"),
        {"kind": _LOCK_USER_DOCUMENTS, "user_id": user_id},
    )


def _check_parent(tree: _Tree, parent_id: int, moving_id: int | None) -> DocumentNode:
    parent = tree.nodes.get(parent_id)
    if parent is None:
        # 客户端给的 ID 查不到与无权访问一样（CLAUDE.md）。
        raise HTTPException(404, PARENT_NOT_FOUND)
    if moving_id is not None and (parent_id == moving_id or parent_id in tree.descendants(moving_id)):
        raise HTTPException(422, "不能移到自己或自己的子笔记下面")
    height = tree.height(moving_id) if moving_id is not None else 1
    if tree.depth(parent_id) + height > DOCUMENT_MAX_DEPTH:
        raise HTTPException(422, f"子笔记最多 {DOCUMENT_MAX_DEPTH} 层")
    return parent


def _update_related(
    session: Session, document: DocumentORM, values: dict, *, user_id: int, group_key: str, operation: str,
) -> DocumentTreeItem:
    """连带修改另一篇笔记（子孙改分类、删除时上移、重命名分类）：核对并递增版本，写一条审计。"""
    before = _meta(document)
    if document_repository.update_if_version(session, document.id, document.version, values, user_id=user_id) != 1:
        raise HTTPException(409, STALE_VERSION)
    session.refresh(document)
    audit_service.record_document_event(
        session, "document_updated", document.id, user_id=user_id, group_key=group_key,
        details={"before": before, "after": _meta(document), "changed": sorted(set(values) - {"updated_at"}),
                 "operation": operation},
    )
    return to_tree_item(document)


def resolve_links(session: Session, links: list[DocLink], *, user_id: int) -> list[DocumentLinkRead]:
    """按标题把互链解析到本人的文档；同名多篇按最近更新排序，找不到时 document_ids 为空。"""
    found = document_repository.find_documents_by_titles(session, [link.title for link in links], user_id=user_id)
    ids_by_title: dict[str, list[int]] = defaultdict(list)
    for document in found:  # 仓储已按最近更新排序
        ids_by_title[document.title.strip()].append(document.id)
    return [
        DocumentLinkRead(text=link.text, title=link.title, heading=link.heading, document_ids=ids_by_title.get(link.title, []))
        for link in links
    ]


# ---------- 新建 ----------

def create_document(
    session: Session, data: DocumentCreate, request_id: str | None = None, *, user_id: int,
    edit_session: str | None = None,
) -> DocumentSummary:
    """edit_session：前端的编辑会话 ID（请求头 X-Edit-Session），作为审计分组键（spec-library-editor 1.5）。"""
    with session.begin():
        payload_hash = None
        if request_id is not None:
            session.execute(
                text("SELECT pg_advisory_xact_lock(:kind, hashtext(:key))"),
                {"kind": _LOCK_CREATE_KEY, "key": request_id},
            )
            payload_hash = _hash(json.dumps(data.model_dump(mode="json"), sort_keys=True, ensure_ascii=False))
            previous = session.get(DocumentCreateRequestORM, request_id)
            if previous is not None:
                # 幂等键全局唯一：别人用过的键不能回放出别人的文档信息。
                if previous.user_id != user_id:
                    raise HTTPException(409, "幂等键已被使用，请换一个新的幂等键")
                if previous.payload_hash != payload_hash:
                    raise HTTPException(409, "幂等键已用于不同的创建请求")
                return DocumentSummary.model_validate(previous.result_snapshot)

        _lock_user_documents(session, user_id)
        if document_repository.count_documents(session, user_id=user_id) >= DOCUMENT_MAX_PER_USER:
            raise HTTPException(409, f"资料库已满 {DOCUMENT_MAX_PER_USER} 篇，请删除不用的笔记后再试")

        category = data.category
        if data.parent_id is not None:
            parent = _check_parent(_Tree(document_repository.list_tree(session, user_id=user_id)), data.parent_id, None)
            if "category" in data.model_fields_set and data.category != parent.category:
                raise HTTPException(422, "子笔记的分类与父笔记相同")
            category = parent.category

        now = now_utc()
        if category is not None:
            _ensure_category(session, category, user_id=user_id, now=now)
        document = document_repository.insert_document(session, DocumentORM(
            user_id=user_id,
            title=data.title,
            category=category,
            content=data.content,
            content_hash=_hash(data.content),
            parent_id=data.parent_id,
            version=1,
            created_at=now,
            updated_at=now,
        ))
        document_repository.replace_chunks(session, document, split_markdown(document.content))
        audit_service.record_document_event(
            session, "document_created", document.id, user_id=user_id,
            details={"document": _meta(document)}, request_id=request_id, group_key=edit_session,
        )
        summary = to_summary(document)
        if request_id is not None:
            session.add(DocumentCreateRequestORM(
                request_id=request_id,
                user_id=user_id,
                payload_hash=payload_hash,
                result_snapshot=summary.model_dump(mode="json"),
                created_at=int(now.timestamp()),
            ))
    return summary


# ---------- 修改与删除 ----------

def _placement(
    tree: _Tree, document: DocumentORM, provided: dict
) -> tuple[str | None, int | None]:
    """按 spec-library-editor 1.4 的组合规则算出新的 (分类, 父笔记)。"""
    category, parent_id = document.category, document.parent_id
    if provided.get("parent_id") is not None:
        parent = _check_parent(tree, provided["parent_id"], document.id)
        if "category" in provided and provided["category"] != parent.category:
            raise HTTPException(422, "子笔记的分类与父笔记相同")
        return parent.category, parent.id
    if "parent_id" in provided:  # 显式 null：移到分类顶层，可以同时指定分类
        return provided.get("category", category), None
    if "category" in provided and provided["category"] != category:
        # 只改分类：子笔记的分类必须与父笔记相同，所以等于移出父笔记（PRD D12）。
        return provided["category"], None
    return category, parent_id


def update_document(
    session: Session, document_id: int, data: DocumentUpdate, expected_version: int, *, user_id: int,
    edit_session: str | None = None,
) -> DocumentRead:
    provided = data.model_dump(include=data.model_fields_set)
    structural = "category" in provided or "parent_id" in provided
    with session.begin():
        if structural:
            # 先取用户级锁再锁行；只改标题、正文的请求不取用户级锁，两者不会互相等待成死锁。
            _lock_user_documents(session, user_id)
        document = document_repository.get_document(session, document_id, user_id=user_id, for_update=True)
        if document is None:
            raise HTTPException(404, NOT_FOUND)
        if document.version != expected_version:
            raise HTTPException(409, STALE_VERSION)

        before = _meta(document)
        values = {
            field: provided[field] for field in ("title", "content")
            if field in provided and provided[field] != getattr(document, field)
        }
        tree = _Tree(document_repository.list_tree(session, user_id=user_id)) if structural else None
        if tree is not None:
            category, parent_id = _placement(tree, document, provided)
            if category != document.category:
                values["category"] = category
            if parent_id != document.parent_id:
                values["parent_id"] = parent_id
        changed = [field for field in ("title", "category", "content", "parent_id") if field in values]
        if not changed:
            raise HTTPException(409, NO_CHANGE)

        now = now_utc()
        if values.get("category") is not None:
            _ensure_category(session, values["category"], user_id=user_id, now=now)
        values["updated_at"] = now
        if "content" in values:
            values["content_hash"] = _hash(values["content"])
        if document_repository.update_if_version(
            session, document_id, expected_version, values, user_id=user_id
        ) != 1:
            raise HTTPException(409, STALE_VERSION)

        session.refresh(document)
        # 标题也在 search_text 里，改标题同样要重建片段；只改分类、父笔记时片段不变。
        if "title" in changed or "content" in changed:
            document_repository.replace_chunks(session, document, split_markdown(document.content))

        # 改了结构的请求单独成组，不混进编辑会话（spec-library-editor 1.5）。
        moved = "category" in changed or "parent_id" in changed
        group_key = str(uuid4()) if moved else edit_session
        details = {"before": before, "after": _meta(document), "changed": changed}
        if moved:
            details["operation"] = OP_MOVE
        audit_service.record_document_event(
            session, "document_updated", document_id, user_id=user_id, details=details, group_key=group_key,
        )

        related: list[DocumentTreeItem] = []
        if "category" in changed and tree is not None:
            # 子孙的分类始终与父笔记相同，跟着一起改（PRD D12）。
            descendants = document_repository.get_documents(session, tree.descendants(document_id), user_id=user_id)
            for descendant in sorted(descendants, key=lambda d: (d.created_at, d.id)):
                related.append(_update_related(
                    session, descendant, {"category": document.category, "updated_at": now},
                    user_id=user_id, group_key=group_key, operation=OP_MOVE,
                ))
        result = _to_read(session, document)
        result.related = related
    return result


def delete_document(
    session: Session, document_id: int, expected_version: int, *, user_id: int
) -> DocumentChanges:
    """硬删除（PRD D13）；子笔记上移一级，挂到被删笔记的父笔记下（资料库改版 PRD D14）。"""
    with session.begin():
        _lock_user_documents(session, user_id)
        document = document_repository.get_document(session, document_id, user_id=user_id, for_update=True)
        if document is None:
            raise HTTPException(404, NOT_FOUND)
        if document.version != expected_version:
            raise HTTPException(409, STALE_VERSION)
        before = _meta(document)
        children = document_repository.get_children(session, document_id, user_id=user_id)
        group_key = str(uuid4()) if children else None
        now = now_utc()
        # 先移走子笔记再删除，外键的 ON DELETE SET NULL 不会被触发。
        related = [
            _update_related(
                session, child, {"parent_id": document.parent_id, "updated_at": now},
                user_id=user_id, group_key=group_key, operation=OP_REPARENT_ON_DELETE,
            )
            for child in children
        ]
        if document_repository.delete_if_version(session, document_id, expected_version, user_id=user_id) != 1:
            raise HTTPException(409, STALE_VERSION)
        # 片段由外键级联删除；图片不在这里删除，由清理任务处理（PRD D24）。
        details = {"before": before}
        if children:
            details["operation"] = OP_REPARENT_ON_DELETE
        audit_service.record_document_event(
            session, "document_deleted", document_id, user_id=user_id, details=details, group_key=group_key,
        )
    return DocumentChanges(related=related)


def rename_category(session: Session, data: CategoryRename, *, user_id: int) -> DocumentChanges:
    """把一个分类改名，分类下所有笔记的分类一起改；新名称已存在时合并进去（资料库改版 PRD D15、Q1）。
    空分类也可以改名。分类事件先写，与改到的笔记事件共用一个分组键，留痕页合并成一行。"""
    if data.old_name == data.new_name:
        raise HTTPException(409, NO_CHANGE)
    with session.begin():
        _lock_user_documents(session, user_id)
        category = document_repository.get_category(session, data.old_name, user_id=user_id)
        documents = document_repository.list_by_category(session, data.old_name, user_id=user_id)
        if category is None and not documents:
            raise HTTPException(404, CATEGORY_NOT_FOUND)
        group_key = str(uuid4())
        now = now_utc()
        merged = document_repository.get_category(session, data.new_name, user_id=user_id) is not None
        if category is not None and merged:
            document_repository.delete_category(session, data.old_name, user_id=user_id)
        elif category is not None:
            category.name = data.new_name
        else:
            _ensure_category(session, data.new_name, user_id=user_id, now=now)
        audit_service.record_category_event(
            session, "category_renamed", user_id=user_id, group_key=group_key,
            details={"before": {"category": data.old_name}, "after": {"category": data.new_name},
                     "operation": OP_RENAME_CATEGORY, "merged": merged, "documents": len(documents)},
        )
        related = [
            _update_related(
                session, document, {"category": data.new_name, "updated_at": now},
                user_id=user_id, group_key=group_key, operation=OP_RENAME_CATEGORY,
            )
            for document in documents
        ]
    return DocumentChanges(related=related)


# ---------- 分类（资料库改版 PRD D15 v0.5） ----------

def _ensure_category(session: Session, name: str, *, user_id: int, now: datetime) -> None:
    """笔记用到的分类必须在分类表里；新分类受每人上限约束。调用方已持有用户级咨询锁。"""
    if document_repository.get_category(session, name, user_id=user_id) is not None:
        return
    if document_repository.count_categories(session, user_id=user_id) >= CATEGORY_MAX_PER_USER:
        raise HTTPException(409, f"分类最多 {CATEGORY_MAX_PER_USER} 个，请先删除不用的空分类")
    document_repository.ensure_category(session, name, user_id=user_id, created_at=now)


def to_category_read(name: str, created_at: datetime) -> CategoryRead:
    return CategoryRead(name=name, created_at=_local(created_at))


def list_categories(session: Session, *, user_id: int) -> list[CategoryRead]:
    """本人全部分类，含空分类；按新建顺序。"""
    return [
        to_category_read(category.name, category.created_at)
        for category in document_repository.list_categories(session, user_id=user_id)
    ]


def create_category(session: Session, data: CategoryCreate, *, user_id: int) -> CategoryRead:
    with session.begin():
        _lock_user_documents(session, user_id)
        if document_repository.get_category(session, data.name, user_id=user_id) is not None:
            raise HTTPException(409, f"分类「{data.name}」已经有了")
        now = now_utc()
        _ensure_category(session, data.name, user_id=user_id, now=now)
        audit_service.record_category_event(
            session, "category_created", user_id=user_id, details={"category": data.name},
        )
    return to_category_read(data.name, now)


def delete_category(session: Session, name: str, expected_documents: int, *, user_id: int) -> list[int]:
    """删除分类，连同分类下的全部笔记（子笔记与父笔记同分类，整棵子树一起删除）；返回删掉的笔记 ID。

    expected_documents 是用户确认时看到的笔记数，与库里不一致（别处刚新建或移入了笔记）时拒绝，
    避免删掉用户没看到的笔记。每篇笔记写一条删除事件，分类事件最后写，共用一个分组键，留痕页合并成一行。
    图片不在这里删除，由清理任务处理（PRD D24）。"""
    with session.begin():
        _lock_user_documents(session, user_id)
        category = document_repository.get_category(session, name, user_id=user_id)
        documents = document_repository.list_by_category(session, name, user_id=user_id)
        if category is None and not documents:
            raise HTTPException(404, CATEGORY_NOT_FOUND)
        if len(documents) != expected_documents:
            raise HTTPException(409, f"分类「{name}」下现在有 {len(documents)} 篇笔记，与确认时不一致，请刷新后再删除")
        group_key = str(uuid4()) if documents else None
        deleted_ids = [document.id for document in documents]
        for document in documents:
            audit_service.record_document_event(
                session, "document_deleted", document.id, user_id=user_id, group_key=group_key,
                details={"before": _meta(document), "operation": OP_DELETE_CATEGORY},
            )
        # 片段由外键级联删除；同一分类内的父子一起删除，parent_id 的 ON DELETE SET NULL 不会留下孤儿。
        document_repository.delete_by_category(session, name, user_id=user_id)
        document_repository.delete_category(session, name, user_id=user_id)
        details: dict = {"category": name}
        if documents:
            details |= {"operation": OP_DELETE_CATEGORY, "documents": len(documents)}
        audit_service.record_category_event(
            session, "category_deleted", user_id=user_id, details=details, group_key=group_key,
        )
    return deleted_ids
