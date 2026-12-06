<script setup lang="ts">
/**
 * 资料库文档页（资料库改版 PRD 5.4、5.5、D8–D10，spec 2.6、3.1–3.6）：阅读态与编辑态在同一页切换。
 * 阅读态沿用旧文档页的渲染、定位和互链跳转；点"编辑"原地挂载编辑器，修改自动保存（useAutosave.ts），点"完成"回到阅读态。
 * /library/new 也是这个组件：进入即为编辑态，第一次保存后 replace 成 /library/:id，编辑器不重新挂载。
 */
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, RouterLink, useRoute, useRouter, type LocationQuery } from 'vue-router'
import { api, ApiError, type DocumentRead, type DocumentSummary } from '../api'
import { DOCUMENT_MAX_CHARS } from '../documentImport'
import { clearMarks, locate, locateNotice } from '../documentLocate'
import { headingText, renderDocument } from '../documentMarkdown'
import type { MarkdownEditor } from '../editor'
import { ancestors, applyRelated, categoryNames, categoryPath, depth, library, libraryUi, loadTree, MAX_DEPTH, saveUi, shortTime, upsert } from '../library'
import { deleteDocument, exportDocument, libraryDialogs, newDocument, openMenu, type MenuItem } from '../libraryActions'
import { state } from '../state'
import { createAutosave, UNTITLED, type Autosave, type LeaveChoice } from '../useAutosave'
import Icon from '../components/Icon.vue'
import LeaveDialog from '../components/editor/LeaveDialog.vue'
import ShortcutsDialog from '../components/editor/ShortcutsDialog.vue'

// 编辑器连同 src/editor/ 在第一次进入编辑态时才加载（spec 3.4）
const DocEditor = defineAsyncComponent(() => import('../components/editor/DocEditor.vue'))

const route = useRoute()
const router = useRouter()
const doc = ref<DocumentRead | null>(null)
const missing = ref(false)
const loadError = ref('')
const notice = ref('')
const body = ref<HTMLElement | null>(null)
const scroller = ref<HTMLElement | null>(null)
const activeHeading = ref<number | null>(null)
const showShortcuts = ref(false)

const isNew = computed(() => route.params.id === 'new')
const documentId = computed(() => (isNew.value ? null : Number(route.params.id)))
const fromChat = computed(() => route.query.from === 'chat')
const rendered = computed(() => doc.value ? renderDocument(doc.value.content, doc.value.links) : { html: '', headings: [] })
/** 目录里的元数据：在目录里移动、重命名分类后，这里不用重新请求也是最新的。 */
const meta = computed(() => (currentId.value === null ? undefined : library.items.get(currentId.value)))
const category = computed(() => (meta.value ?? doc.value)?.category ?? null)

function list(value: LocationQuery[string]): string[] {
  return (Array.isArray(value) ? value : value ? [value] : []).filter((item): item is string => typeof item === 'string' && item !== '')
}
function single(value: LocationQuery[string]): string {
  return list(value)[0] ?? ''
}

// ---------- 编辑态的状态 ----------

type EditSession = {
  /** 笔记 ID；新建还没保存时为 null */
  id: number | null
  /** 新建子笔记的父笔记 */
  parentId: number | null
  /** 编辑器的初始 Markdown */
  initial: string
  /** 进入时光标所在的小节（阅读态小节序号，从 1 开始）；null 为正文开头；'title' 为选中标题 */
  focus: number | null | 'title'
  /** 每次进入编辑态递增，保证重新挂载编辑器 */
  key: number
}
const session = ref<EditSession | null>(null)
const editor = shallowRef<MarkdownEditor | null>(null)
const autosave = shallowRef<Autosave | null>(null)
const title = ref('')
const editCategory = ref<string | null>(null)
/** 停止输入后更新：字数、Markdown 源码面板、大纲 */
const liveMarkdown = ref('')
const editHeadings = ref<{ level: number; text: string }[]>([])
const titleEl = ref<HTMLTextAreaElement | null>(null)
/** 正文里还没上传的本地图片（文件名），停止输入后更新；横幅里可以选文件补上 */
const localImages = ref<string[]>([])
const imagesDismissed = ref(false)
const fillingImages = ref(false)
const imageInput = ref<HTMLInputElement | null>(null)
/** 刚导入时上传失败的图片（文件名和原因） */
const importFailures = ref<string[]>([])
const leavePrompt = ref<{ resolve: (choice: LeaveChoice) => void } | null>(null)
let editSessionId = ''
let editCount = 0
/** 离开页面途中保存时创建了笔记，不再 replace 地址（否则会取消正在进行的跳转） */
let leaving = false
/** 进入编辑态时阅读位置：小节标题离正文区顶部的距离 */
let enterOffset: number | null = null
let enterScrollTop = 0

const editing = computed(() => session.value !== null)
/** 正在看或正在编辑的笔记 ID；新建还没保存时为 null */
const currentId = computed(() => (session.value ? session.value.id : documentId.value))
const newChild = computed(() => session.value?.id === null && session.value.parentId !== null)
const crumbs = computed(() => {
  const id = currentId.value
  if (id !== null) return ancestors(id)
  const parentId = session.value?.parentId
  const parent = parentId != null ? library.items.get(parentId) : undefined
  return parent ? [...ancestors(parent.id), parent] : []
})
const shownCategory = computed(() => (editing.value ? editCategory.value : category.value))
const shownTitle = computed(() => (editing.value ? title.value.trim() || UNTITLED : doc.value?.title ?? meta.value?.title ?? ''))
const updatedAt = computed(() => meta.value?.updated_at ?? doc.value?.updated_at ?? null)

// ---------- 加载与定位 ----------

let loadRequest = 0
async function load({ keepPosition = false } = {}) {
  const id = documentId.value
  if (id === null) return
  const current = ++loadRequest
  if (!keepPosition) { missing.value = false; loadError.value = ''; notice.value = '' }
  try {
    const result = await api.document(id)
    if (current !== loadRequest) return
    doc.value = result
    upsert(result)
    if (!keepPosition) await relocate()
  } catch (error) {
    if (current !== loadRequest) return
    doc.value = null
    if (error instanceof ApiError && (error.status === 404 || error.status === 422)) {
      missing.value = true
      // 在别处删掉了：刷新目录，去掉这篇（它的子笔记也会变）
      if (error.status === 404) void loadTree(true)
    } else loadError.value = error instanceof Error ? error.message : '加载笔记失败'
  }
}

function scrollTop() { scroller.value?.scrollTo({ top: 0 }) }

/** 按查询参数定位：h 是小节路径，q 是引文（文档 PRD D17）。 */
async function relocate() {
  await nextTick()
  const container = body.value
  if (!container || !doc.value) return
  const wanted = list(route.query.h)
  const quote = single(route.query.q)
  const sameName = Number(single(route.query.same))
  if (!wanted.length && !quote) {
    clearMarks(container)
    scrollTop()
    notice.value = sameName > 1 ? `有 ${sameName} 篇同名笔记，已打开最近更新的一篇。` : ''
    return
  }
  const result = locate(container, rendered.value.headings, wanted, quote)
  if (result.kind === 'top') scrollTop()
  // 从资料库搜索进入时，关键词可能只在图片说明里，定位不到不算"内容已修改"。
  const messages = [route.query.from === 'search' ? '' : locateNotice(result, wanted, quote)]
  if (sameName > 1) messages.push(`有 ${sameName} 篇同名笔记，已打开最近更新的一篇。`)
  notice.value = messages.filter(Boolean).join(' ')
}

// 地址里的笔记变了：新建页每次进入（含查询参数不同）都是新的草稿；正在编辑的笔记刚创建后 replace 地址时不重新加载。
watch(() => (isNew.value ? route.fullPath : String(route.params.id)), () => {
  if (session.value && session.value.id !== null && route.params.id === String(session.value.id)) return
  if (session.value) closeEditor()
  if (isNew.value) startNew()
  else void load()
}, { immediate: true })
watch(() => [route.query.h, route.query.q, route.query.same], () => { if (doc.value && !editing.value) void relocate() })

// 在目录里移动了这篇笔记、或删除了它的父笔记时版本号会变：阅读时重新取一次；编辑时只接受结构变化（spec 3.2）。
watch(() => meta.value?.version, version => {
  if (version === undefined) return
  const save = autosave.value
  if (editing.value) {
    if (save && save.state.id !== null && version > save.state.version) void adoptLatest(save)
    return
  }
  if (doc.value && version > doc.value.version) void load({ keepPosition: true })
})
async function adoptLatest(save: Autosave) {
  try {
    const latest = await api.document(save.state.id!)
    const change = save.adopt(latest)
    if (!change) return
    doc.value = latest
    if (editCategory.value === change.from) editCategory.value = change.to
  } catch { /* 下次保存时按 409 / 404 处理 */ }
}

// 目录里的"重命名"带 ?edit=title、导入后带 ?edit=1 进来：进入编辑态，然后去掉这个参数。
watch(() => [route.query.edit, doc.value?.id] as const, ([value]) => {
  if (!value || !doc.value || doc.value.id !== documentId.value || editing.value) return
  startEdit(value === 'title' ? 'title' : null)
  const { edit: _, ...query } = route.query
  void router.replace({ query })
}, { immediate: true })

// ---------- 阅读态 ----------

/** 正文里的互链在站内跳转，不新开标签页。 */
function onBodyClick(event: MouseEvent) {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a.doc-link')
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return
  event.preventDefault()
  const heading = link.dataset.heading
  const query: Record<string, string | string[]> = {}
  if (heading) query.h = [heading]
  if (link.dataset.sameName) query.same = link.dataset.sameName
  if (fromChat.value) query.from = 'chat'
  void router.push({ path: `/library/${link.dataset.docId}`, query })
}

// 代码块高亮（spec 3.7）：正文里有代码块时才加载高亮模块
watch([() => (editing.value ? '' : rendered.value.html), body], async () => {
  const container = body.value
  if (!container || editing.value || !container.querySelector('pre > code')) return
  const { highlightBlocks } = await import('../editor/highlight')
  if (body.value === container) await highlightBlocks(container)
}, { flush: 'post' })

// ---------- 大纲 ----------

/** 大纲只列 1–4 级标题，按最高一级对齐缩进；编辑时取编辑器里的标题。 */
const outline = computed(() => {
  const items = editing.value
    ? editHeadings.value.map((heading, index) => ({ index: index + 1, level: heading.level, text: heading.text }))
    : rendered.value.headings.map(heading => ({ index: heading.index, level: heading.level, text: headingText(heading.path[heading.path.length - 1] ?? '') }))
  return items.filter(item => item.level <= 4)
})
const outlineTop = computed(() => Math.min(...outline.value.map(heading => heading.level), 6))

function headingElement(index: number): HTMLElement | null {
  return editing.value ? editor.value?.headingElement(index - 1) ?? null : document.getElementById(`sec-${index}`)
}
function scrollToHeading(index: number) {
  headingElement(index)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
/** 已经滚过正文区顶部（留 40 px 余量）的最后一个标题；滚到底时取最后一个，短文档的末尾小节也能高亮。 */
function headingAtTop<T extends { index: number }>(headings: T[]): T | null {
  const container = scroller.value
  if (container && headings.length && container.scrollTop > 0 && container.scrollTop + container.clientHeight >= container.scrollHeight - 4) {
    return headings[headings.length - 1]!
  }
  const top = (container?.getBoundingClientRect().top ?? 0) + 40
  let found: T | null = null
  for (const heading of headings) {
    const element = headingElement(heading.index)
    if (element && element.getBoundingClientRect().top <= top) found = heading
  }
  return found
}
function onScroll() {
  if (libraryUi.aside === 'outline') activeHeading.value = headingAtTop(outline.value)?.index ?? null
}

function toggleAside(kind: 'outline' | 'markdown') {
  libraryUi.aside = libraryUi.aside === kind ? 'none' : kind
  saveUi()
}

// ---------- 进入与退出编辑态（spec 3.1） ----------

function edit() {
  // 记下视口顶部所在的小节和它离顶部的距离，编辑器挂载后滚到同一位置、光标放在小节开头
  const heading = headingAtTop(rendered.value.headings)
  const element = heading ? headingElement(heading.index) : null
  const box = scroller.value?.getBoundingClientRect()
  startEdit(heading?.index ?? null, {
    scrollTop: scroller.value?.scrollTop ?? 0,
    offset: element && box ? element.getBoundingClientRect().top - box.top : null,
  })
}

function startEdit(focus: EditSession['focus'], position: { scrollTop: number; offset: number | null } = { scrollTop: 0, offset: null }) {
  const current = doc.value
  if (!current || editing.value) return
  enterScrollTop = position.scrollTop
  enterOffset = position.offset
  editSessionId = crypto.randomUUID()
  title.value = current.title
  editCategory.value = category.value
  liveMarkdown.value = current.content
  editHeadings.value = []
  importFailures.value = libraryDialogs.importMissing?.id === current.id ? libraryDialogs.importMissing.items : []
  libraryDialogs.importMissing = null
  localImages.value = []
  imagesDismissed.value = false
  session.value = { id: current.id, parentId: current.parent_id, initial: current.content, focus, key: ++editCount }
  void nextTick(resizeTitle)
}

/** /library/new?category=&parent=&title=：进入即为编辑态，光标在标题上（有标题时在正文）。 */
function startNew() {
  const parentId = Number(single(route.query.parent)) || null
  const parent = parentId !== null ? library.items.get(parentId) : undefined
  editSessionId = crypto.randomUUID()
  doc.value = null
  missing.value = false
  loadError.value = ''
  notice.value = ''
  title.value = single(route.query.title).slice(0, 100)
  editCategory.value = parent ? parent.category : single(route.query.category) || null
  liveMarkdown.value = ''
  editHeadings.value = []
  importFailures.value = []
  localImages.value = []
  imagesDismissed.value = false
  enterOffset = null
  enterScrollTop = 0
  session.value = { id: null, parentId, initial: '', focus: title.value ? null : 'title', key: ++editCount }
  void nextTick(resizeTitle)
}

// 新建页：目录里显示临时条目；父笔记的分类在目录加载后才知道
// immediate：直接打开 /library/new 时，startNew 在这个监听注册之前就已经执行
watch(() => (session.value?.id === null ? { parentId: session.value.parentId, category: editCategory.value, title: title.value } : null), draft => {
  library.draft = draft
}, { deep: true, immediate: true })
watch(() => (newChild.value ? library.items.get(session.value!.parentId!)?.category : undefined), value => {
  if (value !== undefined) editCategory.value = value
})

async function onEditorReady(instance: MarkdownEditor) {
  const current = session.value
  if (!current) return
  editor.value = instance
  // 载入后编辑器内部的规范化不算修改：以第一次输出的 Markdown 为比较基准（spec 3.1、PRD D4）
  const baseline = instance.getMarkdown()
  const baselineTitle = current.id === null ? '' : doc.value?.title ?? ''
  liveMarkdown.value = baseline
  editHeadings.value = instance.headings()
  localImages.value = instance.localImages()
  autosave.value = createAutosave({
    id: current.id,
    version: doc.value?.version ?? 0,
    baseline: { title: baselineTitle, content: baseline, category: editCategory.value },
    parentId: current.id === null ? current.parentId : null,
    editSession: editSessionId,
    read: () => ({ title: title.value, content: instance.getMarkdown(), category: editCategory.value }),
    hasPendingUploads: () => instance.hasPendingUploads(),
    onCreated,
    onSaved,
  })
  await nextTick()
  if (current.focus === 'title') {
    titleEl.value?.focus()
    titleEl.value?.select()
  } else {
    const element = instance.placeCursor(current.focus === null ? null : current.focus - 1)
    const container = scroller.value
    if (container) {
      container.scrollTop = enterScrollTop
      if (element && enterOffset !== null) container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top - enterOffset
    }
  }
  // 编辑器加载期间改了标题、或从互链"新建这篇"带着标题进来：也要保存
  if (title.value !== baselineTitle) autosave.value.change()
}

function onCreated(created: DocumentSummary) {
  upsert(created)
  library.draft = null
  if (session.value) session.value = { ...session.value, id: created.id }
  if (!leaving) void router.replace({ path: `/library/${created.id}`, query: fromChat.value ? { from: 'chat' } : {} })
}

function onSaved(updated: DocumentRead) {
  doc.value = updated
  upsert(updated)
  applyRelated(updated.related)
}

let liveTimer: ReturnType<typeof setTimeout> | undefined
function onEditorChange() {
  autosave.value?.change()
  clearTimeout(liveTimer)
  liveTimer = setTimeout(() => {
    const instance = editor.value
    if (!instance) return
    liveMarkdown.value = instance.getMarkdown()
    editHeadings.value = instance.headings()
    localImages.value = instance.localImages()
    onScroll()
  }, 400)
}

/** 点"完成"：立即保存，成功后回到阅读态；失败留在编辑态，状态栏显示原因。 */
let finishNotice = ''
async function finishEdit() {
  const save = autosave.value
  if (!session.value || !save) return
  if (fillingImages.value) { state.error = '图片还在上传，上传完成后再点"完成"。'; return }
  await waitForUploads()
  if (!(await save.flush())) {
    if (save.state.waitingUpload) state.error = '还有图片在上传，上传完成后再点"完成"。'
    // 冲突、已删除有顶部横幅说明；其余失败留在编辑态，说明原因（之后保存成功、离开时收起）
    else if (save.state.status === 'failed' || save.state.status === 'invalid') state.toast = finishNotice = `没有保存成功，修改还在页面上：${save.state.message}`
    return
  }
  const id = save.state.id
  const version = save.state.version
  const position = scroller.value?.scrollTop ?? 0
  const parentId = session.value.parentId
  const emptyCategory = editCategory.value
  closeEditor()
  if (id === null) {
    // 新建页什么都没写：不创建，回到父笔记或分类
    await router.replace(parentId !== null ? `/library/${parentId}` : categoryPath(emptyCategory))
    return
  }
  if (!doc.value || doc.value.id !== id || doc.value.version !== version) await load({ keepPosition: true })
  await nextTick()
  if (scroller.value) scroller.value.scrollTop = position
}

function closeEditor() {
  if (finishNotice && state.toast === finishNotice) state.toast = ''
  finishNotice = ''
  autosave.value?.dispose()
  autosave.value = null
  editor.value = null
  session.value = null
  library.draft = null
  library.saveFailed = null
  importFailures.value = []
  localImages.value = []
  clearTimeout(liveTimer)
}

// 保存失败时目录里在这篇笔记旁显示提示点
watch(() => [autosave.value?.state.status, autosave.value?.state.id] as const, ([status, id]) => {
  library.saveFailed = id != null && (status === 'failed' || status === 'conflict' || status === 'deleted' || status === 'invalid') ? id : null
  if (status === 'saved' && finishNotice && state.toast === finishNotice) state.toast = ''
  // 保存时才发现已被删除：刷新目录，去掉这篇
  if (status === 'deleted') void loadTree(true)
})

// ---------- 离开（PRD D9） ----------

/**
 * 补上本地图片：粘贴来的 Markdown 引用了本机文件（如 ![](./img/a.png)），浏览器不能按路径读取，
 * 由用户选择这些文件，按文件名对上后上传、替换（规则与导入相同，旧 D23）。外链图片不下载（PRD D6）。
 */
async function onPickImages(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  const instance = editor.value
  if (!instance || !files.length || fillingImages.value) return
  const wanted = new Set(instance.localImages().map(name => name.toLowerCase()))
  const matched = files.filter(file => wanted.has(file.name.toLowerCase()))
  const unmatched = files.length - matched.length
  const urls = new Map<string, string>()
  const failed: string[] = []
  fillingImages.value = true
  // 串行上传：避免并发请求同时通过总量检查（与导入一致）
  for (const file of matched) {
    try { urls.set(file.name.toLowerCase(), (await api.uploadImage(file)).url) } catch (error) {
      failed.push(`${file.name}（${error instanceof Error ? error.message : '上传失败'}）`)
    }
  }
  fillingImages.value = false
  if (editor.value !== instance) return // 上传期间离开了编辑态
  const replaced = urls.size ? instance.fillImages(urls) : 0
  const parts: string[] = []
  if (replaced) parts.push(`已补上 ${urls.size} 张图片`)
  if (unmatched) parts.push(`${unmatched} 个文件和正文里的图片名字对不上，没有上传`)
  if (parts.length) state.toast = `${parts.join('；')}。`
  if (failed.length) state.error = `图片上传失败：${failed.join('、')}`
}

async function waitForUploads() {
  for (let i = 0; i < 60 && editor.value?.hasPendingUploads(); i++) await new Promise(resolve => setTimeout(resolve, 500))
}

/** 先保存；保存不了时问"继续编辑 / 放弃修改 / 重试保存"。返回是否可以离开。 */
async function confirmLeave(): Promise<boolean> {
  const save = autosave.value
  if (!session.value || !save) return true
  leaving = true
  try {
    for (;;) {
      await waitForUploads()
      if (await save.flush()) return true
      const choice = await new Promise<LeaveChoice>(resolve => { leavePrompt.value = { resolve } })
      leavePrompt.value = null
      if (choice === 'discard') return true
      if (choice === 'stay') return false
    }
  } finally {
    leaving = false
  }
}

onBeforeRouteLeave(async () => {
  const ok = await confirmLeave()
  if (ok) closeEditor()
  return ok
})
onBeforeRouteUpdate(async to => {
  const id = session.value?.id
  // 只改了查询参数、或新建后 replace 成正式地址
  if (!session.value || (id != null && to.params.id === String(id))) return true
  const ok = await confirmLeave()
  if (ok) closeEditor()
  return ok
})

function onBeforeUnload(event: BeforeUnloadEvent) {
  const save = autosave.value
  if (session.value && save && (save.state.status !== 'saved' || editor.value?.hasPendingUploads())) event.preventDefault()
}
function onVisibility() {
  if (document.visibilityState === 'hidden') void autosave.value?.flush()
}
function onKeydown(event: KeyboardEvent) {
  if (!editing.value || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's' || event.shiftKey || event.altKey) return
  event.preventDefault() // 阻止浏览器的"另存为"
  void autosave.value?.flush()
}
onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('keydown', onKeydown)
  closeEditor()
})

// ---------- 标题与分类 ----------

function resizeTitle() {
  const element = titleEl.value
  if (!element) return
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight}px`
}
function onTitleInput() {
  // 标题只有一行：粘贴进来的换行换成空格
  if (/[\r\n]/.test(title.value)) title.value = title.value.replace(/[\r\n]+/g, ' ')
  resizeTitle()
  autosave.value?.change()
}
function onTitleKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  editor.value?.placeCursor(null)
}

function categoryMenu(event: MouseEvent) {
  const current = editCategory.value
  const isChild = (meta.value?.parent_id ?? doc.value?.parent_id ?? null) !== null
  const items: MenuItem[] = [
    { kind: 'label', label: isChild ? '改分类会把这篇笔记移出父笔记' : '选择分类，或输入新分类后回车' },
    { kind: 'input', placeholder: '新分类名称', maxlength: 30, onSubmit: value => setCategory(value.trim() || null) },
    ...categoryNames.value.map(name => ({ label: name, icon: 'folder', checked: name === current, onSelect: () => setCategory(name) })),
    { kind: 'separator' },
    { label: '不分类', icon: 'x', checked: current === null, onSelect: () => setCategory(null) },
  ]
  openMenu(event.currentTarget as Element, items)
}
function setCategory(name: string | null) {
  if (name === editCategory.value) return
  editCategory.value = name
  // 分类变化走同一个保存队列，立即保存，目录随之更新
  autosave.value?.change()
  void autosave.value?.flush()
}

// ---------- 横幅：冲突、已删除、导入时缺的图片 ----------

const saveStatus = computed(() => autosave.value?.state.status ?? null)

async function copyMine() {
  const content = editor.value?.getMarkdown() ?? liveMarkdown.value
  try {
    await navigator.clipboard.writeText(`# ${title.value.trim() || UNTITLED}\n\n${content}`)
    state.toast = '已复制标题和正文，可以粘贴到别处保存。'
  } catch {
    state.error = '复制失败，请在 Markdown 源码面板里手动复制。'
    libraryUi.aside = 'markdown'
  }
}
/** 冲突时丢掉本地修改，取最新版本回到阅读态（不提供强制覆盖，PRD D9）。 */
async function loadLatest() {
  closeEditor()
  await load({ keepPosition: true })
}
async function leaveDeleted() {
  const target = categoryPath(editCategory.value)
  closeEditor()
  await router.push(target)
}
function dismissTip() {
  libraryUi.tipDismissed = true
  saveUi()
}

/** 顶部栏的保存状态：编辑中 / 保存中… / 已保存 / 保存失败（PRD 5.5）。 */
const saveView = computed(() => {
  const save = autosave.value?.state
  if (!editing.value || !save) return null
  switch (save.status) {
    case 'conflict': case 'deleted': return { cls: 'error', icon: 'alert', text: '保存失败', title: save.status === 'conflict' ? '这篇笔记已在别处修改' : '这篇笔记已被删除', retry: false }
    case 'failed': return { cls: 'error', icon: 'alert', text: '保存失败', title: save.message, retry: true }
    case 'invalid': return { cls: 'error', icon: 'alert', text: save.message || '保存失败', title: save.message, retry: false }
    case 'saving': case 'retrying': return { cls: 'saving', icon: 'loader', text: '保存中…', title: save.status === 'retrying' ? `${save.message}，正在重试` : '', retry: false }
    case 'dirty': return save.waitingUpload
      ? { cls: 'saving', icon: 'loader', text: '等待图片上传…', title: '', retry: false }
      : { cls: 'dirty', icon: '', text: '编辑中', title: '', retry: false }
    default: return save.id === null ? null : { cls: 'ok', icon: 'check', text: '已保存', title: updatedAt.value ? `最后保存于 ${shortTime(updatedAt.value)}` : '', retry: false }
  }
})

// ---------- "…"菜单 ----------

function moreMenu(event: MouseEvent) {
  const id = currentId.value
  const items: MenuItem[] = [{ label: '快捷键与 Markdown 写法', icon: 'keyboard', onSelect: () => { showShortcuts.value = true } }]
  if (id !== null) {
    items.push(
      { label: '导出为 .md', icon: 'download', onSelect: () => { void exportDocument(id) } },
      { label: '新建子笔记', icon: 'plus', disabled: depth(id) >= MAX_DEPTH, onSelect: () => newDocument({ parentId: id }) },
      { label: '移动到…', icon: 'folder', onSelect: () => { libraryDialogs.move = id } },
      { label: '宽版正文', icon: 'width', checked: libraryUi.wide, onSelect: () => { libraryUi.wide = !libraryUi.wide; saveUi() } },
      { kind: 'separator' },
      { label: '删除', icon: 'trash', danger: true, onSelect: () => { void deleteDocument(id) } },
    )
  }
  openMenu(event.currentTarget as Element, items, { align: 'right' })
}
</script>

<template>
  <div class="lib-doc" :class="{ wide: libraryUi.wide, editing }">
    <header class="lib-doc-header">
      <RouterLink v-if="fromChat" class="lib-back" to="/chat"><Icon name="chevron-left" :size="14" />返回对话</RouterLink>
      <nav class="lib-crumbs" aria-label="位置">
        <RouterLink to="/library">资料库</RouterLink>
        <template v-if="doc || meta || editing">
          <span class="sep">/</span><RouterLink :to="categoryPath(shownCategory)">{{ shownCategory ?? '未分类' }}</RouterLink>
          <template v-for="parent in crumbs" :key="parent.id"><span class="sep">/</span><RouterLink :to="`/library/${parent.id}`" :title="parent.title">{{ parent.title }}</RouterLink></template>
          <span class="sep">/</span><span class="here" :class="{ untitled: editing && !title.trim() }">{{ shownTitle }}</span>
        </template>
      </nav>
      <div v-if="doc || editing" class="lib-head-actions">
        <span v-if="saveView" class="lib-save-state" :class="saveView.cls" :title="saveView.title" role="status" aria-live="polite">
          <Icon v-if="saveView.icon" :name="saveView.icon" :size="14" /><span v-else class="s-dot" /><span class="s-text">{{ saveView.text }}</span>
          <button v-if="saveView.retry" type="button" class="lib-save-retry" @click="autosave?.retry()">重试</button>
        </span>
        <button v-if="editing" class="outline" type="button" title="保存并回到阅读" @click="finishEdit"><Icon name="check" :size="14" />完成</button>
        <button v-else class="solid" type="button" @click="edit"><Icon name="edit" :size="14" />编辑</button>
        <span class="lib-vsep" />
        <button type="button" class="lib-icon-btn" :class="{ on: libraryUi.aside === 'outline' }" title="大纲" aria-label="大纲" :aria-pressed="libraryUi.aside === 'outline'" @click="toggleAside('outline')"><Icon name="outline" :size="16" /></button>
        <button type="button" class="lib-icon-btn" :class="{ on: libraryUi.aside === 'markdown' }" title="Markdown 源码" aria-label="Markdown 源码" :aria-pressed="libraryUi.aside === 'markdown'" @click="toggleAside('markdown')"><Icon name="markdown" :size="16" /></button>
        <button type="button" class="lib-icon-btn" title="更多" aria-label="更多操作" aria-haspopup="menu" @click="moreMenu"><Icon name="more" :size="16" /></button>
      </div>
    </header>
    <!-- 编辑态的格式工具栏由编辑器组件传送到这里 -->
    <div v-if="editing" id="lib-editor-toolbar" class="lib-toolbar-slot" />

    <div class="lib-doc-body">
      <div ref="scroller" class="lib-doc-scroll" @scroll.passive="onScroll">
        <div class="lib-paper">
          <template v-if="session">
            <div v-if="saveStatus === 'conflict'" class="lib-banner warn" role="alert">
              <Icon name="alert" :size="17" />
              <div class="b-main"><b>这篇笔记已在别处修改</b>（例如另一个浏览器标签页），你最近的修改没有保存。为了不覆盖别处的内容，自动保存已暂停。
                <div class="b-actions"><button class="outline" type="button" @click="copyMine"><Icon name="copy" :size="14" />复制我的内容</button><button class="solid" type="button" @click="loadLatest">加载最新版本</button></div>
              </div>
            </div>
            <div v-else-if="saveStatus === 'deleted'" class="lib-banner warn" role="alert">
              <Icon name="alert" :size="17" />
              <div class="b-main"><b>这篇笔记已被删除</b>，你最近的修改没有保存。可以先复制内容。
                <div class="b-actions"><button class="outline" type="button" @click="copyMine"><Icon name="copy" :size="14" />复制我的内容</button><button class="outline" type="button" @click="leaveDeleted">离开</button></div>
              </div>
            </div>
            <div v-if="localImages.length && !imagesDismissed" class="lib-banner info" role="status">
              <Icon name="image" :size="17" />
              <div class="b-main"><b>{{ localImages.length }} 张图片还没上传</b>：{{ localImages.join('、') }}。图片还在你的电脑上，选择这些文件后会按文件名对上、上传并替换。
                <div v-if="importFailures.length" class="b-sub">导入时上传失败：{{ importFailures.join('、') }}</div>
                <div class="b-actions"><button class="outline" type="button" :disabled="fillingImages" @click="imageInput?.click()"><Icon name="upload" :size="14" />{{ fillingImages ? '上传中…' : '选择图片文件' }}</button></div>
              </div>
              <button class="b-close" type="button" aria-label="关闭提示" @click="imagesDismissed = true"><Icon name="x" :size="14" /></button>
              <input ref="imageInput" type="file" multiple hidden accept="image/png,image/jpeg,image/gif,image/webp" @change="onPickImages" />
            </div>
            <div v-if="!libraryUi.tipDismissed" class="lib-paper-tip">
              <b>新的写法</b>
              <div class="tip-items"><span><kbd>/</kbd> 插入内容</span><span>选中文字出现工具栏</span><span><kbd>[[</kbd> 链接其他笔记</span><span><kbd>##</kbd> 加空格等 Markdown 写法照样可用</span></div>
              <button class="b-close" type="button" aria-label="不再提示" @click="dismissTip"><Icon name="x" :size="14" /></button>
            </div>
            <textarea
              ref="titleEl" v-model="title" class="lib-doc-title lib-title-input" rows="1" maxlength="100" placeholder="无标题文档"
              spellcheck="false" aria-label="标题" @input="onTitleInput" @keydown="onTitleKeydown"
            />
            <div class="lib-doc-meta">
              <button
                type="button" class="lib-cat-chip edit" :class="{ none: !editCategory }" :disabled="newChild"
                :title="newChild ? '子笔记的分类跟随父笔记' : '设置分类'" aria-haspopup="menu" @click="categoryMenu"
              ><Icon :name="editCategory ? 'folder' : 'plus'" :size="12" />{{ editCategory ?? (newChild ? '未分类' : '添加分类') }}</button>
              <template v-if="updatedAt && session.id !== null"><span class="m-sep">·</span><span>最后更新 {{ shortTime(updatedAt) }}</span></template>
              <span class="m-sep">·</span><span :class="{ over: liveMarkdown.length > DOCUMENT_MAX_CHARS }">{{ liveMarkdown.length }} 字</span>
            </div>
            <DocEditor :key="session.key" :content="session.initial" :document-id="session.id" :category="editCategory" @ready="onEditorReady" @change="onEditorChange" />
          </template>
          <div v-else-if="missing" class="empty-state document-missing"><div class="empty-symbol"><Icon name="book" :size="23" /></div><h3>文档已删除</h3><p>这篇笔记已经不在资料库里了。</p></div>
          <div v-else-if="loadError" class="notice" role="alert">{{ loadError }}<span><button type="button" @click="load()">重试</button></span></div>
          <template v-else-if="doc">
            <div v-if="notice" class="document-notice" role="status">{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''">×</button></div>
            <h1 class="lib-doc-title">{{ doc.title }}</h1>
            <div class="lib-doc-meta">
              <RouterLink class="lib-cat-chip" :class="{ none: !category }" :to="categoryPath(category)"><Icon name="folder" :size="12" />{{ category ?? '未分类' }}</RouterLink>
              <span>最后更新 {{ shortTime(doc.updated_at) }}</span><span class="m-sep">·</span><span>{{ doc.content_chars }} 字</span>
            </div>
            <article ref="body" class="markdown-content document-body" @click="onBodyClick" v-html="rendered.html" />
            <p v-if="!doc.content.trim()" class="tiny">这篇笔记还没有内容，点"编辑"开始写。</p>
          </template>
          <p v-else class="tiny document-loading">正在加载…</p>
        </div>
      </div>

      <aside v-if="(doc || editing) && libraryUi.aside === 'outline'" class="lib-aside as-outline" aria-label="大纲">
        <div class="lib-aside-head">大纲</div>
        <nav class="lib-toc">
          <button v-for="heading in outline" :key="heading.index" type="button" :class="{ active: activeHeading === heading.index }" :style="{ '--lv': heading.level - outlineTop }" :title="heading.text" @click="scrollToHeading(heading.index)">{{ heading.text }}</button>
          <p v-if="!outline.length" class="lib-toc-empty">正文里还没有标题。</p>
        </nav>
      </aside>
      <aside v-else-if="(doc || editing) && libraryUi.aside === 'markdown'" class="lib-aside as-markdown" aria-label="Markdown 源码">
        <div class="lib-aside-head">Markdown 源码<button type="button" class="lib-icon-btn" aria-label="关闭" @click="toggleAside('markdown')"><Icon name="x" :size="14" /></button></div>
        <template v-if="editing">
          <p class="lib-aside-note">只读，停止输入后更新。<span :class="{ over: liveMarkdown.length > DOCUMENT_MAX_CHARS }">{{ liveMarkdown.length }} / {{ DOCUMENT_MAX_CHARS }} 字符</span></p>
          <pre class="lib-md-source">{{ liveMarkdown }}</pre>
        </template>
        <template v-else-if="doc">
          <p class="lib-aside-note">只读。<span :class="{ over: doc.content.length > DOCUMENT_MAX_CHARS }">{{ doc.content.length }} / {{ DOCUMENT_MAX_CHARS }} 字符</span></p>
          <pre class="lib-md-source">{{ doc.content }}</pre>
        </template>
      </aside>
    </div>

    <LeaveDialog v-if="leavePrompt && autosave" :status="autosave.state.status" :message="autosave.state.message" :uploading="Boolean(editor?.hasPendingUploads())" @choose="leavePrompt.resolve($event)" />
    <ShortcutsDialog v-if="showShortcuts" @close="showShortcuts = false" />
  </div>
</template>
