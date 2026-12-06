/**
 * 资料库目录数据（spec-library-editor 2.3）：本人全部笔记的元数据，左侧目录、首页、分类页、"移动到…"共用。
 * 与 state.ts 一样用 reactive 对象 + 函数；结构变更用接口返回的 related 更新，不重新拉取。
 */
import { computed, reactive } from 'vue'
import { api, type DocumentSummary, type DocumentTreeItem } from './api'
import { auth } from './auth'
import { localParts, today } from './format'

/** 子笔记层数上限，与后端 DOCUMENT_MAX_DEPTH 一致（资料库改版 PRD D12）。 */
export const MAX_DEPTH = 5

/** 新建页还没保存时，目录里临时显示的"无标题文档"（PRD D10）。 */
export type DraftDoc = { parentId: number | null; category: string | null; title: string }

export const library = reactive({
  items: new Map<number, DocumentTreeItem>(),
  /** 全部分类名，含还没有笔记的空分类（PRD D15 v0.5）；笔记用到的分类也会加进来 */
  categories: new Set<string>(),
  draft: null as DraftDoc | null,
  /** 正在编辑、保存失败的笔记：目录里在它旁边显示提示点（PRD 5.3） */
  saveFailed: null as number | null,
  /** 数据属于哪个用户：同一浏览器换账号时立即丢掉上一个账号的目录。 */
  userId: null as number | null,
  loaded: false,
  loading: false,
  error: '',
})

let pending: Promise<void> | null = null

export function loadTree(force = false): Promise<void> {
  const userId = auth.user?.id ?? null
  if (library.userId !== userId) {
    library.items = new Map()
    library.categories = new Set()
    library.loaded = false
    library.userId = userId
    Object.assign(libraryUi, readUi())
  }
  if (library.loaded && !force) return Promise.resolve()
  if (pending) return pending
  library.loading = true
  pending = Promise.all([api.documentTree(), api.documentCategories()])
    .then(([items, categories]) => {
      library.items = new Map(items.map(item => [item.id, item]))
      library.categories = new Set(categories.map(category => category.name))
      library.loaded = true
      library.error = ''
    })
    .catch(error => { library.error = error instanceof Error ? error.message : '加载资料库失败' })
    .finally(() => { library.loading = false; pending = null })
  return pending
}

export function toTreeItem(doc: DocumentSummary | DocumentTreeItem): DocumentTreeItem {
  return {
    id: doc.id, title: doc.title, category: doc.category, parent_id: doc.parent_id,
    version: doc.version, created_at: doc.created_at, updated_at: doc.updated_at,
  }
}
export function upsert(doc: DocumentSummary | DocumentTreeItem) {
  library.items.set(doc.id, toTreeItem(doc))
  // 后端在笔记新建、移到新分类时会补上分类记录，这里保持一致
  if (doc.category) library.categories.add(doc.category)
}
export function applyRelated(related: DocumentTreeItem[] | undefined) { for (const item of related ?? []) upsert(item) }
export function remove(id: number) { library.items.delete(id) }

// ---------- 派生数据 ----------

const byCreated = (a: DocumentTreeItem, b: DocumentTreeItem) => a.created_at.localeCompare(b.created_at) || a.id - b.id
const byUpdated = (a: DocumentTreeItem, b: DocumentTreeItem) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id

/** 全部笔记，按创建顺序（同级笔记的排列顺序）。 */
export const allDocs = computed(() => [...library.items.values()].sort(byCreated))

export type CategoryGroup = {
  /** 分类名；未分类为 null */
  name: string | null
  docs: DocumentTreeItem[]
  updatedAt: string
}

/** 按分类分组，分类名排序，"未分类"最后；没有笔记的空分类也列出（docs 为空）。 */
export const categoryGroups = computed<CategoryGroup[]>(() => {
  const groups = new Map<string, DocumentTreeItem[]>()
  for (const name of library.categories) groups.set(name, [])
  for (const doc of allDocs.value) {
    const key = doc.category ?? ''
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(doc)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => Number(a === '') - Number(b === '') || a.localeCompare(b, 'zh-CN'))
    .map(([key, docs]) => ({
      name: key || null,
      docs,
      updatedAt: docs.reduce((latest, doc) => (doc.updated_at > latest ? doc.updated_at : latest), ''),
    }))
})

export const categoryNames = computed(() => categoryGroups.value.flatMap(group => (group.name ? [group.name] : [])))

export function findGroup(name: string | null): CategoryGroup | undefined {
  return categoryGroups.value.find(group => group.name === name)
}

/** 一组笔记里的顶层：没有父笔记，或父笔记不在这一组里。 */
export function topLevel(docs: DocumentTreeItem[]): DocumentTreeItem[] {
  const ids = new Set(docs.map(doc => doc.id))
  return docs.filter(doc => doc.parent_id === null || !ids.has(doc.parent_id))
}

export function childrenOf(id: number): DocumentTreeItem[] {
  return allDocs.value.filter(doc => doc.parent_id === id)
}

/** 从顶层到直接父笔记。 */
export function ancestors(id: number): DocumentTreeItem[] {
  const chain: DocumentTreeItem[] = []
  let current = library.items.get(id)
  while (current?.parent_id != null && chain.length < 20) {
    const parent = library.items.get(current.parent_id)
    if (!parent) break
    chain.unshift(parent)
    current = parent
  }
  return chain
}

export function descendants(id: number): DocumentTreeItem[] {
  return childrenOf(id).flatMap(child => [child, ...descendants(child.id)])
}

/** 顶层为 1。 */
export function depth(id: number): number { return ancestors(id).length + 1 }

/** 以 id 为根的子树层数，没有子笔记为 1。 */
export function height(id: number): number {
  return 1 + Math.max(0, ...childrenOf(id).map(child => height(child.id)))
}

/** 把一组笔记按父子关系展开成带层级的列表（顶层为 0），分类页和"移动到…"用。 */
export function flatTree(docs: DocumentTreeItem[]): { doc: DocumentTreeItem; level: number }[] {
  const walk = (items: DocumentTreeItem[], level: number): { doc: DocumentTreeItem; level: number }[] =>
    items.flatMap(doc => [{ doc, level }, ...walk(childrenOf(doc.id), level + 1)])
  return walk(topLevel(docs), 0)
}

export function recent(count: number): DocumentTreeItem[] {
  return [...library.items.values()].sort(byUpdated).slice(0, count)
}

export function sortByUpdated(docs: DocumentTreeItem[]): DocumentTreeItem[] { return [...docs].sort(byUpdated) }

// ---------- 地址与时间 ----------

export function categoryPath(name: string | null): string {
  return name ? `/library/category/${encodeURIComponent(name)}` : '/library/uncategorized'
}

/** 今天的显示"今天 14:42"，其他显示"11-27 14:42"。 */
export function shortTime(value: string): string {
  const local = localParts(value)
  if (!local) return ''
  return local.date === today() ? `今天 ${local.time}` : `${local.date.slice(5)} ${local.time}`
}

// ---------- 界面偏好（只存在本浏览器，按用户分开） ----------

export type LibraryUi = {
  collapsedCategories: Record<string, boolean>
  collapsedDocs: Record<number, boolean>
  recentCollapsed: boolean
  sidebarCollapsed: boolean
  aside: 'outline' | 'markdown' | 'none'
  wide: boolean
  /** 编辑态顶部的写法提示已关闭 */
  tipDismissed: boolean
}

const defaultUi = (): LibraryUi => ({
  collapsedCategories: {}, collapsedDocs: {}, recentCollapsed: false, sidebarCollapsed: false, aside: 'outline', wide: false, tipDismissed: false,
})
const uiKey = () => `liuhen.library.ui.${auth.user?.id ?? 'anonymous'}`

function readUi(): LibraryUi {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(uiKey()) || 'null')
    return value && typeof value === 'object' ? { ...defaultUi(), ...(value as Partial<LibraryUi>) } : defaultUi()
  } catch { return defaultUi() }
}

export const libraryUi = reactive<LibraryUi>(readUi())

export function saveUi() {
  try { localStorage.setItem(uiKey(), JSON.stringify(libraryUi)) } catch { /* 无痕模式下写不进去也不影响使用 */ }
}

/** 分类折叠状态的键：未分类用空字符串。 */
export const categoryKey = (name: string | null) => name ?? ''
