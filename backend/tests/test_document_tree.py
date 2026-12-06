"""子笔记、目录、分类（新建、删除、重命名）与审计分组（spec-library-editor 1.4–1.7、1.9；PRD D15 v0.5）。使用隔离数据库。"""

import threading
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.api.deps import current_user_id
from backend.app.db.isolated import create_user, isolated_engine
from backend.app.db.session import get_db
from backend.app.main import app
from backend.app.models.operation_event import OperationEventORM
from backend.app.schemas.document import CategoryCreate, CategoryRename, DocumentCreate, DocumentUpdate
from backend.app.services import audit_service, document_service


class TreeTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.database = isolated_engine()
        cls.engine = cls.database.__enter__()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.database.__exit__(None, None, None)

    def setUp(self) -> None:
        self.user = create_user(self.engine, f"u{uuid4().hex[:8]}")
        self.other = create_user(self.engine, f"o{uuid4().hex[:8]}")

    def create(self, title, *, user=None, edit_session=None, **fields):
        """fields 里没给 category 时不放进请求，用来区分"没传"和"传了 null"。"""
        with Session(self.engine) as session:
            return document_service.create_document(
                session, DocumentCreate(title=title, **fields), str(uuid4()),
                user_id=user or self.user, edit_session=edit_session,
            )

    def update(self, document_id, *, user=None, edit_session=None, **changes):
        version = self.get(document_id, user=user).version
        with Session(self.engine) as session:
            return document_service.update_document(
                session, document_id, DocumentUpdate(**changes), version,
                user_id=user or self.user, edit_session=edit_session,
            )

    def delete(self, document_id, *, user=None):
        version = self.get(document_id, user=user).version
        with Session(self.engine) as session:
            return document_service.delete_document(session, document_id, version, user_id=user or self.user)

    def get(self, document_id, *, user=None):
        with Session(self.engine) as session:
            return document_service.get_document(session, document_id, user_id=user or self.user)

    def events(self, *document_ids):
        with Session(self.engine) as session:
            return session.scalars(
                select(OperationEventORM).where(OperationEventORM.document_id.in_(document_ids))
                .order_by(OperationEventORM.id)
            ).all()

    def assert_http(self, status, func, *args, **kwargs) -> HTTPException:
        with self.assertRaises(HTTPException) as raised:
            func(*args, **kwargs)
        self.assertEqual(raised.exception.status_code, status, raised.exception.detail)
        return raised.exception

    def chain(self, depth, category="学习"):
        """建一条 depth 层的链，返回从顶层到最深的文档。"""
        documents = [self.create("L1", category=category)]
        for level in range(2, depth + 1):
            documents.append(self.create(f"L{level}", parent_id=documents[-1].id))
        return documents


class ParentRuleTests(TreeTestCase):
    def test_child_takes_parent_category(self) -> None:
        parent = self.create("父", category="学习")
        child = self.create("子", parent_id=parent.id)
        self.assertEqual((child.parent_id, child.category), (parent.id, "学习"))
        self.assertEqual(self.create("同分类", parent_id=parent.id, category="学习").category, "学习")
        for category in ("其他", None):
            with self.subTest(category=category):
                self.assert_http(422, self.create, "不同分类", parent_id=parent.id, category=category)

    def test_parent_must_exist_and_belong_to_user(self) -> None:
        foreign = self.create("别人的", user=self.other)
        self.assert_http(404, self.create, "子", parent_id=foreign.id)
        self.assert_http(404, self.create, "子", parent_id=10**9)
        mine = self.create("我的")
        self.assert_http(404, self.update, mine.id, parent_id=foreign.id)

    def test_cannot_move_under_self_or_descendant(self) -> None:
        top, middle, leaf = self.chain(3)
        self.assert_http(422, self.update, top.id, parent_id=leaf.id)
        self.assert_http(422, self.update, top.id, parent_id=top.id)
        self.assert_http(422, self.update, middle.id, parent_id=leaf.id)

    def test_depth_limit(self) -> None:
        levels = self.chain(5)
        self.assert_http(422, self.create, "第 6 层", parent_id=levels[-1].id)
        # 两层的子树挂到第 4 层下面会变成 6 层。
        subtree = self.create("子树", category="学习")
        self.create("子树的子", parent_id=subtree.id)
        self.assert_http(422, self.update, subtree.id, parent_id=levels[3].id)
        self.assertEqual(self.update(subtree.id, parent_id=levels[2].id).parent_id, levels[2].id)

    def test_same_placement_is_no_change(self) -> None:
        parent = self.create("父", category="学习")
        child = self.create("子", parent_id=parent.id)
        self.assert_http(409, self.update, child.id, parent_id=parent.id)
        self.assert_http(409, self.update, parent.id, parent_id=None)
        self.assert_http(409, self.update, child.id, category="学习")

    def test_update_rejects_conflicting_category_for_new_parent(self) -> None:
        parent = self.create("父", category="学习")
        other = self.create("另一篇", category="工作")
        self.assert_http(422, self.update, other.id, parent_id=parent.id, category="工作")


class CascadeTests(TreeTestCase):
    def test_parent_category_change_moves_whole_subtree(self) -> None:
        top, middle, leaf = self.chain(3)
        result = self.update(top.id, category="工作")
        self.assertEqual(result.category, "工作")
        self.assertEqual([item.id for item in result.related], [middle.id, leaf.id])
        for document in (middle, leaf):
            fresh = self.get(document.id)
            self.assertEqual((fresh.category, fresh.version), ("工作", 2))

        events = [e for e in self.events(top.id, middle.id, leaf.id) if e.event_type == "document_updated"]
        self.assertEqual(len(events), 3)
        self.assertEqual({e.group_key for e in events}, {events[0].group_key})
        self.assertEqual({e.details["operation"] for e in events}, {"move"})
        self.assertEqual(events[1].details["changed"], ["category"])

    def test_child_category_change_detaches_from_parent(self) -> None:
        top, middle, leaf = self.chain(3)
        result = self.update(middle.id, category="其他")
        self.assertEqual((result.parent_id, result.category), (None, "其他"))
        fresh_leaf = self.get(leaf.id)
        self.assertEqual((fresh_leaf.parent_id, fresh_leaf.category), (middle.id, "其他"))
        self.assertEqual(self.get(top.id).version, 1)

    def test_explicit_null_parent_moves_to_top(self) -> None:
        parent = self.create("父", category="学习")
        child = self.create("子", parent_id=parent.id)
        moved = self.update(child.id, parent_id=None)
        self.assertEqual((moved.parent_id, moved.category), (None, "学习"))
        other = self.create("另一个子", parent_id=parent.id)
        moved = self.update(other.id, parent_id=None, category="工作")
        self.assertEqual((moved.parent_id, moved.category), (None, "工作"))

    def test_move_under_another_parent_adopts_its_category(self) -> None:
        top, middle, leaf = self.chain(3)
        target = self.create("工作笔记", category="工作")
        result = self.update(middle.id, parent_id=target.id)
        self.assertEqual((result.parent_id, result.category, [i.id for i in result.related]),
                         (target.id, "工作", [leaf.id]))
        self.assertEqual(self.get(leaf.id).category, "工作")

    def test_reparent_within_category_keeps_descendants_untouched(self) -> None:
        top, middle, leaf = self.chain(3)
        sibling = self.create("同分类", category="学习")
        result = self.update(middle.id, parent_id=sibling.id)
        self.assertEqual((result.parent_id, result.related), (sibling.id, []))
        self.assertEqual(self.get(leaf.id).version, 1)


class DeleteAndRenameTests(TreeTestCase):
    def test_delete_moves_children_up_one_level(self) -> None:
        top = self.create("顶层", category="学习")
        middle = self.create("中间", parent_id=top.id)
        first = self.create("子一", parent_id=middle.id)
        second = self.create("子二", parent_id=middle.id)
        changes = self.delete(middle.id)
        self.assertEqual([item.id for item in changes.related], [first.id, second.id])
        for child in (first, second):
            fresh = self.get(child.id)
            self.assertEqual((fresh.parent_id, fresh.category, fresh.version), (top.id, "学习", 2))

        events = self.events(middle.id, first.id, second.id)
        self.assertEqual([e.event_type for e in events], ["document_created"] * 3 + ["document_updated"] * 2 + ["document_deleted"])
        grouped = events[3:]
        self.assertEqual(len({e.group_key for e in grouped}), 1)
        self.assertIsNotNone(grouped[0].group_key)
        self.assertEqual({e.details["operation"] for e in grouped}, {"reparent_on_delete"})

        # 顶层笔记被删时，子笔记成为分类下的顶层笔记。
        self.assertEqual(self.get(top.id).version, 1)
        self.delete(top.id)
        self.assertEqual(self.get(first.id).parent_id, None)

    def test_delete_without_children_has_no_group(self) -> None:
        document = self.create("单独")
        self.assertEqual(self.delete(document.id).related, [])
        [_, deleted] = self.events(document.id)
        self.assertIsNone(deleted.group_key)
        self.assertNotIn("operation", deleted.details)

    def test_rename_category_merges_and_records_each_document(self) -> None:
        first = self.create("一", category="学习")
        child = self.create("一的子", parent_id=first.id)
        existing = self.create("已有", category="工作")
        self.create("别人的", category="学习", user=self.other)
        with Session(self.engine) as session:
            changes = document_service.rename_category(
                session, CategoryRename(old_name=" 学习 ", new_name="工作"), user_id=self.user
            )
        self.assertEqual([item.id for item in changes.related], [first.id, child.id])
        self.assertEqual({self.get(i).category for i in (first.id, child.id, existing.id)}, {"工作"})
        self.assertEqual(self.get(child.id).parent_id, first.id)
        events = [e for e in self.events(first.id, child.id) if e.event_type == "document_updated"]
        self.assertEqual({e.details["operation"] for e in events}, {"rename_category"})
        self.assertEqual(len({e.group_key for e in events}), 1)

        with Session(self.engine) as session:
            self.assertEqual([item.category for item in document_service.list_tree(session, user_id=self.other)], ["学习"])

    def test_rename_rejections(self) -> None:
        self.create("一", category="学习")
        with Session(self.engine) as session:
            self.assert_http(404, document_service.rename_category, session,
                             CategoryRename(old_name="没有", new_name="新"), user_id=self.user)
        with Session(self.engine) as session:
            self.assert_http(409, document_service.rename_category, session,
                             CategoryRename(old_name="学习", new_name="学习"), user_id=self.user)
        for fields in ({"old_name": "  ", "new_name": "新"}, {"old_name": "学习", "new_name": "x" * 31}):
            with self.subTest(fields=fields), self.assertRaises(ValidationError):
                CategoryRename(**fields)


class CategoryTests(TreeTestCase):
    def categories(self, user=None):
        with Session(self.engine) as session:
            return [c.name for c in document_service.list_categories(session, user_id=user or self.user)]

    def create_category(self, name, user=None):
        with Session(self.engine) as session:
            return document_service.create_category(session, CategoryCreate(name=name), user_id=user or self.user)

    def delete_category(self, name, documents=0, user=None):
        with Session(self.engine) as session:
            return document_service.delete_category(session, name, documents, user_id=user or self.user)

    def category_events(self, user=None):
        with Session(self.engine) as session:
            return session.scalars(
                select(OperationEventORM)
                .where(OperationEventORM.user_id == (user or self.user), OperationEventORM.event_type.like("category%"))
                .order_by(OperationEventORM.id)
            ).all()

    def test_empty_category_is_kept_until_deleted(self) -> None:
        created = self.create_category(" 读书 ")
        self.assertEqual(created.name, "读书")
        self.assertEqual(self.categories(), ["读书"])
        self.assertEqual(self.categories(user=self.other), [])
        self.assert_http(409, self.create_category, "读书")
        # 别人可以有同名分类
        self.create_category("读书", user=self.other)

        document = self.create("第一篇", category="读书")
        self.delete(document.id)
        self.assertEqual(self.categories(), ["读书"])
        self.delete_category("读书")
        self.assertEqual(self.categories(), [])
        self.assert_http(404, self.delete_category, "读书")
        self.assertEqual(self.categories(user=self.other), ["读书"])

        events = self.category_events()
        self.assertEqual([(e.event_type, e.details["category"]) for e in events],
                         [("category_created", "读书"), ("category_deleted", "读书")])
        self.assertTrue(all(e.task_id is None and e.document_id is None for e in events))

    def test_delete_category_removes_its_documents(self) -> None:
        parent = self.create("父", category="学习", content="# 一\n正文")
        child = self.create("子", parent_id=parent.id)
        grandchild = self.create("孙", parent_id=child.id)
        kept = self.create("别的分类", category="工作")
        others = self.create("别人的", category="学习", user=self.other)
        # 确认时看到的笔记数不对（别处刚加了笔记）：拒绝，什么都不删
        self.assert_http(409, self.delete_category, "学习", 2)
        self.assertEqual(self.get(parent.id).title, "父")

        deleted = self.delete_category("学习", 3)
        self.assertEqual(sorted(deleted), sorted([parent.id, child.id, grandchild.id]))
        for document_id in deleted:
            self.assert_http(404, self.get, document_id)
        self.assertEqual(self.categories(), ["工作"])
        self.assertEqual(self.get(kept.id).title, "别的分类")
        self.assertEqual(self.get(others.id, user=self.other).category, "学习")
        self.assertEqual(self.categories(user=self.other), ["学习"])
        self.assert_http(404, self.delete_category, "学习", 0)

        # 每篇一条删除事件，分类事件最后写，共用分组键；留痕页合并成一行，代表事件是分类删除
        documents = [e for e in self.events(parent.id, child.id, grandchild.id) if e.event_type == "document_deleted"]
        [category_event] = [e for e in self.category_events() if e.event_type == "category_deleted"]
        self.assertEqual(len(documents), 3)
        self.assertEqual({e.group_key for e in documents}, {category_event.group_key})
        self.assertEqual({e.details["operation"] for e in documents}, {"delete_category"})
        self.assertEqual(category_event.details, {"category": "学习", "operation": "delete_category", "documents": 3})
        self.assertGreater(category_event.id, max(e.id for e in documents))
        with Session(self.engine) as session:
            page = audit_service.page_events(session, user_id=self.user, page=1, page_size=10,
                                             category="documents", grouped=True)
        top = page.items[0]
        self.assertEqual((top.event_type, top.group.operation, top.group.document_count), ("category_deleted", "delete_category", 3))

    def test_documents_register_their_category(self) -> None:
        document = self.create("一", category="学习")
        self.update(document.id, category="工作")
        # 移走后原分类保留为空分类；只有显式新建、删除写分类事件
        self.assertEqual(self.categories(), ["学习", "工作"])
        self.assertEqual(self.category_events(), [])

    def test_rename_empty_category_and_merge(self) -> None:
        self.create_category("草稿")
        with Session(self.engine) as session:
            self.assertEqual(document_service.rename_category(
                session, CategoryRename(old_name="草稿", new_name="想法"), user_id=self.user).related, [])
        self.assertEqual(self.categories(), ["想法"])

        document = self.create("一", category="学习")
        with Session(self.engine) as session:
            document_service.rename_category(session, CategoryRename(old_name="学习", new_name="想法"), user_id=self.user)
        self.assertEqual(self.categories(), ["想法"])
        self.assertEqual(self.get(document.id).category, "想法")

        renamed = [e for e in self.category_events() if e.event_type == "category_renamed"]
        self.assertEqual([(e.details["before"]["category"], e.details["after"]["category"], e.details["merged"])
                          for e in renamed], [("草稿", "想法", False), ("学习", "想法", True)])
        [document_event] = [e for e in self.events(document.id) if e.event_type == "document_updated"]
        self.assertEqual(document_event.group_key, renamed[1].group_key)

    def test_category_limit(self) -> None:
        with patch.object(document_service, "CATEGORY_MAX_PER_USER", 2):
            self.create_category("一")
            self.create("笔记", category="二")
            self.assert_http(409, self.create_category, "三")
            self.assert_http(409, self.create, "笔记", category="三")
            # 已有的分类不受上限影响
            self.create("笔记", category="一")

    def test_category_audit_is_listed_with_documents(self) -> None:
        self.create_category("读书")
        with Session(self.engine) as session:
            page = audit_service.page_events(session, user_id=self.user, page=1, page_size=10,
                                             category="documents", grouped=True)
        self.assertEqual([item.event_type for item in page.items], ["category_created"])


class TreeAndAuditTests(TreeTestCase):
    def test_tree_lists_metadata_of_own_documents_in_creation_order(self) -> None:
        parent = self.create("父", category="学习", content="很长的正文")
        child = self.create("子", parent_id=parent.id)
        self.create("别人的", user=self.other)
        with Session(self.engine) as session:
            items = document_service.list_tree(session, user_id=self.user)
        self.assertEqual([(i.id, i.parent_id, i.category) for i in items],
                         [(parent.id, None, "学习"), (child.id, parent.id, "学习")])
        self.assertNotIn("content", items[0].model_dump())

    def test_edit_session_groups_saves_but_structure_changes_get_their_own_group(self) -> None:
        edit = str(uuid4())
        document = self.create("笔记", category="学习", edit_session=edit)
        self.update(document.id, content="第一次", edit_session=edit)
        self.update(document.id, content="第二次", edit_session=edit)
        self.update(document.id, category="工作", edit_session=edit)
        self.update(document.id, content="没带会话")
        keys = [e.group_key for e in self.events(document.id)]
        self.assertEqual(keys[:3], [edit, edit, edit])
        self.assertNotIn(keys[3], (None, edit))
        self.assertIsNone(keys[4])

    def test_grouped_paging_merges_each_group_into_one_row(self) -> None:
        edit = str(uuid4())
        document = self.create("会话里的笔记", edit_session=edit)
        for content in ("一", "二", "三"):
            self.update(document.id, content=content, edit_session=edit)
        single = self.create("单条")

        with Session(self.engine) as session:
            flat = audit_service.page_events(session, user_id=self.user, page=1, page_size=10)
            page = audit_service.page_events(session, user_id=self.user, page=1, page_size=10, grouped=True)
            first_only = audit_service.page_events(session, user_id=self.user, page=1, page_size=1, grouped=True)
            expanded = audit_service.list_events(session, user_id=self.user, group_key=edit)
        self.assertEqual(flat.total, 5)
        self.assertEqual((page.total, page.total_pages), (2, 1))
        self.assertEqual([item.document_id for item in page.items], [single.id, document.id])
        self.assertIsNone(page.items[0].group)
        group = page.items[1].group
        self.assertEqual((group.size, group.document_count, group.has_created, group.changed, group.before),
                         (4, 1, True, ["content"], None))
        self.assertEqual(page.items[1].details["after"]["content_chars"], 1)
        self.assertEqual((first_only.total_pages, first_only.items[0].document_id), (2, single.id))
        self.assertEqual(len(expanded), 4)

    def test_grouped_row_of_a_move_is_the_moved_document(self) -> None:
        """移动时子孙的事件写在后面；合并行要显示被移动的那篇，而不是最后一篇子孙。"""
        top, middle, leaf = self.chain(3)
        target = self.create("工作笔记", category="工作")
        self.update(top.id, parent_id=target.id)
        with Session(self.engine) as session:
            row = audit_service.page_events(session, user_id=self.user, page=1, page_size=1, grouped=True).items[0]
        self.assertEqual((row.document_id, row.subject_title), (top.id, "L1"))
        self.assertEqual((row.group.operation, row.group.size, row.group.document_count), ("move", 3, 3))
        self.assertEqual((row.details["before"]["parent_id"], row.details["after"]["parent_id"]), (None, target.id))

    def test_concurrent_mutual_moves_do_not_create_a_cycle(self) -> None:
        a = self.create("A", category="学习")
        b = self.create("B", category="学习")
        barrier = threading.Barrier(2)
        outcomes: list[object] = []

        def move(document, parent):
            barrier.wait()
            try:
                with Session(self.engine) as session:
                    document_service.update_document(
                        session, document.id, DocumentUpdate(parent_id=parent.id), 1, user_id=self.user
                    )
                outcomes.append("ok")
            except HTTPException as error:
                outcomes.append(error.status_code)

        threads = [threading.Thread(target=move, args=(a, b)), threading.Thread(target=move, args=(b, a))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(outcomes, key=str), [422, "ok"])
        parents = {self.get(a.id).parent_id, self.get(b.id).parent_id}
        self.assertIn(None, parents)


class TreeApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.database = isolated_engine()
        cls.engine = cls.database.__enter__()

        def test_db():
            with Session(cls.engine) as session:
                yield session

        app.dependency_overrides[get_db] = test_db
        app.dependency_overrides[current_user_id] = lambda: cls.user
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.client.close()
        app.dependency_overrides.clear()
        cls.database.__exit__(None, None, None)

    def setUp(self) -> None:
        type(self).user = create_user(self.engine, f"u{uuid4().hex[:8]}")

    def create(self, headers=None, **body):
        response = self.client.post(
            "/documents", headers={"Idempotency-Key": str(uuid4()), **(headers or {})}, json={"content": "", **body},
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_tree_route_is_not_captured_by_document_id(self) -> None:
        parent = self.create(title="父", category="学习", content="正文")
        child = self.create(title="子", parent_id=parent["id"])
        self.assertEqual(child["parent_id"], parent["id"])
        response = self.client.get("/documents/tree")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(i["id"], i["parent_id"]) for i in response.json()], [(parent["id"], None), (child["id"], parent["id"])])
        self.assertNotIn("content", response.json()[0])

    def test_patch_returns_related_and_delete_returns_moved_children(self) -> None:
        parent = self.create(title="父", category="学习")
        child = self.create(title="子", parent_id=parent["id"])
        patched = self.client.patch(f"/documents/{parent['id']}", headers={"If-Match": "1"}, json={"category": "工作"})
        self.assertEqual(patched.status_code, 200, patched.text)
        self.assertEqual([(i["id"], i["category"], i["version"]) for i in patched.json()["related"]],
                         [(child["id"], "工作", 2)])
        deleted = self.client.delete(f"/documents/{parent['id']}", headers={"If-Match": "2"})
        self.assertEqual([(i["id"], i["parent_id"]) for i in deleted.json()["related"]], [(child["id"], None)])

    def test_edit_session_header_is_validated(self) -> None:
        bad = self.client.post(
            "/documents", headers={"Idempotency-Key": str(uuid4()), "X-Edit-Session": "nope"}, json={"title": "t"},
        )
        self.assertEqual(bad.status_code, 422)
        edit = str(uuid4())
        created = self.create(headers={"X-Edit-Session": edit}, title="t")
        updated = self.client.patch(
            f"/documents/{created['id']}", headers={"If-Match": "1", "X-Edit-Session": edit}, json={"content": "x"},
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        page = self.client.get("/audit/events/page", params={"grouped": "true"}).json()
        self.assertEqual((page["total"], page["items"][0]["group"]["size"]), (1, 2))
        expanded = self.client.get("/audit/events", params={"group_key": edit}).json()
        self.assertEqual([e["event_type"] for e in expanded], ["document_updated", "document_created"])

    def test_rename_category_route(self) -> None:
        self.create(title="一", category="学习")
        response = self.client.post("/documents/categories/rename", json={"old_name": "学习", "new_name": "复习"})
        self.assertEqual((response.status_code, response.json()["related"][0]["category"]), (200, "复习"))
        self.assertEqual(
            self.client.post("/documents/categories/rename", json={"old_name": "学习", "new_name": "复习"}).status_code,
            404,
        )

    def test_category_routes(self) -> None:
        created = self.client.post("/documents/categories", json={"name": "读书"})
        self.assertEqual((created.status_code, created.json()["name"]), (201, "读书"))
        self.assertEqual(self.client.post("/documents/categories", json={"name": "读书"}).status_code, 409)
        self.assertEqual(self.client.post("/documents/categories", json={"name": " "}).status_code, 422)
        self.create(title="一", category="学习")
        self.assertEqual([c["name"] for c in self.client.get("/documents/categories").json()], ["读书", "学习"])
        delete = lambda name, documents: self.client.delete(
            "/documents/categories", params={"name": name, "documents": documents}).status_code
        self.assertEqual(self.client.delete("/documents/categories", params={"name": "学习"}).status_code, 422)
        self.assertEqual(delete("学习", 0), 409)
        self.assertEqual(delete("读书", 0), 204)
        self.assertEqual(delete("读书", 0), 404)
        self.assertEqual([c["name"] for c in self.client.get("/documents/categories").json()], ["学习"])
        self.assertEqual(delete("学习", 1), 204)
        self.assertEqual((self.client.get("/documents/categories").json(), self.client.get("/documents/tree").json()), ([], []))
