/**
 * 资料库的通用操作（spec-library-editor 2.4–2.7）：菜单、新建与导入、删除、移动、重命名分类、导出。
 * 侧栏、首页、分类页、文档页共用；菜单、"移动到…"统一由 LibraryLayout 渲染。
 * 新建、导入、重命名都进入文档页的编辑态（spec 3.6）。
 */
import { reactive } from 'vue'
import { api, ApiError, type DocumentChange } from './api'
import { decodeMarkdown, findImageRefs, matchImages, rewriteRefs, titleFromFileName, type ImageRef } from './documentImport'
import { applyRelated, categoryPath, childrenOf, depth, findGroup, library, loadTree, MAX_DEPTH, remove, upsert } from './library'
import { router } from './router'
import { state } from './state'

export type MenuAnchor = { left: number; right: number; top: number; bottom: number }
export type MenuItem =
  | { kind?: 'item'; label: string; icon?: string; danger?: boolean; checked?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: 'separator' }
  | { kind: 'label'; label: string }
  | { kind: 'input'; value?: string; placeholder?: string; maxlength?: number; onSubmit: (value: string) => void }

export const libraryDialogs = reactive({
  menu: null as null | { anchor: MenuAnchor; items: MenuItem[]; align: 'left' | 'right'; owner: string | null },
  /** 正在"移动到…"的笔记 */
  move: null as number | null,
  importing: false,
  /** 刚导入的笔记里上传失败的图片（文件名和原因），文档页在"图片还没上传"横幅里列出 */
  importMissing: null as null | { id: number; items: string[] },
})

// ---------- 菜单 ----------

export function anchorOf(target: Element | MouseEvent): MenuAnchor {
  if (target instanceof MouseEvent) return { left: target.clientX, right: target.clientX, top: target.clientY, bottom: target.clientY }
  const rect = target.getBoundingClientRect()
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
}

/** owner 用来让触发菜单的那一行保持高亮。 */
export function openMenu(target: Element | MouseEvent, items: MenuItem[], { align = 'left', owner = null }: { align?: 'left' | 'right'; owner?: string | null } = {}) {
  libraryDialogs.menu = { anchor: anchorOf(target), items, align, owner }
}
export function closeMenu() { libraryDialogs.menu = null }

export function documentMenuItems(id: number, { includeOpen = true } = {}): MenuItem[] {
  return [
    ...(includeOpen ? [{ label: '打开', icon: 'open', onSelect: () => { void router.push(`/library/${id}`) } }] : []),
    { label: '重命名', icon: 'edit', onSelect: () => { void router.push({ path: `/library/${id}`, query: { edit: 'title' } }) } },
    { label: '移动到…', icon: 'folder', onSelect: () => { libraryDialogs.move = id } },
    { label: '新建子笔记', icon: 'plus', disabled: depth(id) >= MAX_DEPTH, onSelect: () => newDocument({ parentId: id }) },
    { label: '导出为 .md', icon: 'download', onSelect: () => { void exportDocument(id) } },
    { kind: 'separator' },
    { label: '删除', icon: 'trash', danger: true, onSelect: () => { void deleteDocument(id) } },
  ]
}

export function categoryMenuItems(name: string | null): MenuItem[] {
  const items: MenuItem[] = [
    { label: '打开分类页', icon: 'open', onSelect: () => { void router.push(categoryPath(name)) } },
    { label: '在此新建笔记', icon: 'plus', onSelect: () => newDocument({ category: name }) },
  ]
  if (name) {
    items.push(
      { kind: 'separator' },
      { kind: 'label', label: '重命名分类（回车确定）' },
      { kind: 'input', value: name, maxlength: 30, placeholder: '分类名称', onSubmit: value => { void renameCategory(name, value) } },
    )
    // 删除分类连同其中的笔记，点了以后再确认
    items.push({ kind: 'separator' }, { label: '删除分类', icon: 'trash', danger: true, onSelect: () => { void deleteCategory(name) } })
  }
  return items
}

// ---------- 新建与导入 ----------

/** 进入新建页（此时不创建，第一次自动保存时才创建，PRD D10）。子笔记的分类跟随父笔记，由后端决定。 */
export function newDocument({ category = null, parentId = null, title = '' }: { category?: string | null; parentId?: number | null; title?: string } = {}) {
  const query: Record<string, string> = {}
  if (parentId != null) query.parent = String(parentId)
  else if (category) query.category = category
  if (title) query.title = title
  void router.push({ path: '/library/new', query })
}

/** 新建分类（PRD D15 v0.5）：保存到后端，空分类也会留在目录里；建好后打开分类页。 */
export async function newCategory(value: string) {
  const name = value.trim()
  if (!name) return
  if (library.categories.has(name)) {
    state.toast = `「${name}」已经有了。`
  } else {
    try {
      await api.createCategory(name)
      state.toast = `已新建分类「${name}」。`
    } catch (error) {
      // 在别的页面已经建过：刷新目录后照样打开它
      if (!(error instanceof ApiError && error.status === 409)) { state.error = error instanceof Error ? error.message : '新建分类失败'; return }
      void loadTree(true)
    }
    library.categories.add(name)
  }
  await router.push(categoryPath(name))
}

/** "新建分类…"菜单：输入名称后回车。 */
export function newCategoryMenuItems(): MenuItem[] {
  return [
    { kind: 'label', label: '新建分类：输入名称后回车' },
    { kind: 'input', placeholder: '新分类名称', maxlength: 30, onSubmit: value => { void newCategory(value) } },
  ]
}

/** 删除分类，连同其中的全部笔记（含子笔记）。把确认时看到的笔记数发给后端，别处刚加了笔记时后端返回 409、什么都不删。 */
export async function deleteCategory(name: string) {
  const docs = findGroup(name)?.docs ?? []
  const message = docs.length
    ? `删除分类「${name}」？分类下的 ${docs.length} 篇笔记（含子笔记）会一起删除，删除后无法恢复。`
    : `删除分类「${name}」？`
  if (!window.confirm(message)) return
  try {
    await api.deleteCategory(name, docs.length)
    for (const doc of docs) remove(doc.id)
    library.categories.delete(name)
    state.toast = docs.length ? `已删除分类「${name}」和其中的 ${docs.length} 篇笔记。` : `已删除分类「${name}」。`
    const route = router.currentRoute.value
    if (route.path === categoryPath(name) || docs.some(doc => route.params.id === String(doc.id))) await router.push('/library')
  } catch (error) {
    state.error = failure(error, '删除分类失败')
    // 多半是别处改了这个分类：刷新目录，让下一次确认看到的是最新的笔记数
    if (error instanceof ApiError && error.status === 409) void loadTree(true)
  }
}

/** 导入一个 .md（可同时选它引用的图片）：上传图片、替换引用后直接创建，再进入编辑态（旧 D20、D23 的规则，spec 3.6）。 */
export async function importFiles(files: File[], category: string | null = null) {
  const markdown = files.filter(file => /\.(md|markdown)$/i.test(file.name))
  if (markdown.length !== 1) { state.error = '请选择一个 .md 文件（可同时选择它引用的图片）。'; return }
  const source = markdown[0]!
  libraryDialogs.importing = true
  try {
    const content = decodeMarkdown(await source.arrayBuffer())
    const images = files.filter(file => file !== source && file.type.startsWith('image/'))
    // 没有选择的图片不在这里提示：文档页会列出正文里还没上传的图片，可以再选文件补上
    const { matched } = matchImages(findImageRefs(content), images)
    const problems: string[] = []
    // 同一个文件只上传一次；串行上传，避免并发请求同时通过总量检查。
    const uploaded = new Map<File, string>()
    for (const file of new Set(matched.values())) {
      try { uploaded.set(file, (await api.uploadImage(file)).url) } catch (error) {
        problems.push(`${file.name}（${error instanceof Error ? error.message : '上传失败'}）`)
      }
    }
    const urls = new Map<ImageRef, string>()
    for (const [ref, file] of matched) if (uploaded.has(file)) urls.set(ref, uploaded.get(file)!)
    const created = await api.createDocument(
      { title: titleFromFileName(source.name), category, content: rewriteRefs(content, urls) },
      crypto.randomUUID(),
    )
    upsert(created)
    libraryDialogs.importMissing = problems.length ? { id: created.id, items: [...new Set(problems)] } : null
    state.toast = `已导入「${created.title}」。`
    await router.push({ path: `/library/${created.id}`, query: { edit: '1' } })
  } catch (error) {
    state.error = error instanceof Error ? error.message : '导入失败'
  } finally { libraryDialogs.importing = false }
}

// ---------- 删除、移动、重命名、导出 ----------

function failure(error: unknown, fallback: string): string {
  // 结构操作会改到别的笔记的版本，过旧时刷新目录让用户重试。
  if (error instanceof ApiError && error.status === 409) { void loadTree(true); return '笔记已在别处修改，已刷新目录，请再试一次。' }
  return error instanceof Error ? error.message : fallback
}

export async function deleteDocument(id: number): Promise<boolean> {
  const doc = library.items.get(id)
  if (!doc) return false
  const children = childrenOf(id).length
  const extra = children ? `它下面的 ${children} 篇子笔记会移到上一级。` : ''
  if (!window.confirm(`删除「${doc.title}」？删除后无法恢复。${extra}`)) return false
  try {
    const { related } = await api.deleteDocument(id, doc.version)
    remove(id)
    applyRelated(related)
    state.toast = '笔记已删除。'
    if (router.currentRoute.value.params.id === String(id)) await router.push(categoryPath(doc.category))
    return true
  } catch (error) {
    state.error = failure(error, '删除失败')
    return false
  }
}

/** 移到某个分类的顶层，或挂到某篇笔记下面（PRD D13）。 */
export async function moveDocument(id: number, target: { parentId: number } | { category: string | null }): Promise<boolean> {
  const doc = library.items.get(id)
  if (!doc) return false
  const change: DocumentChange = 'parentId' in target ? { parent_id: target.parentId } : { parent_id: null, category: target.category }
  try {
    const updated = await api.updateDocument(id, doc.version, change)
    upsert(updated)
    applyRelated(updated.related)
    state.toast = '已移动。'
    return true
  } catch (error) {
    state.error = failure(error, '移动失败')
    return false
  }
}

export async function renameCategory(oldName: string, newName: string) {
  const name = newName.trim()
  if (!name || name === oldName) return
  try {
    const { related } = await api.renameCategory(oldName, name)
    library.categories.delete(oldName)
    library.categories.add(name)
    applyRelated(related)
    state.toast = related.length ? `已把 ${related.length} 篇笔记移到「${name}」。` : `分类已改名为「${name}」。`
    if (router.currentRoute.value.path === categoryPath(oldName)) await router.replace(categoryPath(name))
  } catch (error) {
    state.error = failure(error, '重命名失败')
  }
}

export async function exportDocument(id: number) {
  try {
    const doc = await api.document(id)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([doc.content], { type: 'text/markdown;charset=utf-8' }))
    link.download = `${doc.title.replace(/[\\/:*?"<>|]/g, '_')}.md`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 2000)
  } catch (error) {
    state.error = error instanceof Error ? error.message : '导出失败'
  }
}
