/**
 * 资料库笔记的自动保存（spec-library-editor 3.2、PRD D9、D10）。
 *
 * 一篇笔记同一时间只有一个保存请求：save() 返回同一个 Promise（running），请求期间的修改由 loop 在请求返回后接着保存，
 * 类似 Java 里单线程的 Executor 串行处理一个队列，只是这里用 async/await 而不是线程。
 * 比较时按后端的规则归一化；与上次保存成功的值相同的字段不发送，全部相同就不发请求。
 */
import { reactive } from 'vue'
import { api, ApiError, type DocumentInput, type DocumentRead, type DocumentSummary } from './api'

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'retrying' | 'failed' | 'conflict' | 'deleted' | 'invalid'
export type DocFields = { title: string; content: string; category: string | null }
/** 离开时修改没保存成功：继续编辑 / 放弃修改 / 重试保存 */
export type LeaveChoice = 'stay' | 'discard' | 'retry'

export const UNTITLED = '无标题文档'
const IDLE_MS = 1500
const MAX_WAIT_MS = 10_000
const RETRY_DELAYS = [2000, 5000, 10_000]

/** 与后端一致：换行统一为 \n、去掉末尾空白；标题为空时用"无标题文档"；分类为空即不分类。 */
export function normalizeFields(fields: DocFields): DocFields {
  return {
    title: fields.title.trim() || UNTITLED,
    content: fields.content.replace(/\r\n?/g, '\n').trimEnd(),
    category: fields.category?.trim() || null,
  }
}

export type AutosaveOptions = {
  /** 已有笔记的 ID 和版本；新建时 id 为 null */
  id: number | null
  version: number
  /** 比较基准：已有笔记是刚进入编辑态时编辑器第一次输出的内容（spec 3.1），新建为空 */
  baseline: DocFields
  /** 新建子笔记的父笔记：分类由后端取父笔记的分类 */
  parentId: number | null
  editSession: string
  /** 当前的标题、正文、分类 */
  read: () => DocFields
  hasPendingUploads: () => boolean
  onCreated: (doc: DocumentSummary) => void
  onSaved: (doc: DocumentRead) => void
}

export type Autosave = ReturnType<typeof createAutosave>

export function createAutosave(options: AutosaveOptions) {
  const state = reactive({
    status: 'saved' as SaveStatus,
    /** 失败原因（422 的说明、网络错误） */
    message: '',
    /** 还有图片在上传，暂缓保存 */
    waitingUpload: false,
    id: options.id,
    version: options.version,
  })
  let saved = normalizeFields(options.baseline)
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let maxTimer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let running: Promise<boolean> | null = null
  /** POST 遇到网络错误后，用同一个请求体和幂等键重试到有明确结果，避免"超时但其实已创建"时建出两篇 */
  let pendingCreate: { body: DocumentInput; key: string } | null = null
  let disposed = false

  const stopped = () => disposed || state.status === 'conflict' || state.status === 'deleted'

  function clearTimers() {
    clearTimeout(idleTimer)
    clearTimeout(maxTimer)
    clearTimeout(retryTimer)
    idleTimer = maxTimer = retryTimer = undefined
  }

  function diff(current: DocFields): Partial<DocFields> | null {
    const changed: Partial<DocFields> = {}
    if (current.title !== saved.title) changed.title = current.title
    if (current.content !== saved.content) changed.content = current.content
    if (current.category !== saved.category) changed.category = current.category
    return Object.keys(changed).length ? changed : null
  }

  /** 有修改：停止输入 1.5 秒后保存，连续输入时最长 10 秒保存一次。 */
  function change() {
    if (stopped()) return
    if (state.status !== 'saving') { state.status = 'dirty'; state.message = '' }
    attempts = 0 // 保存失败后继续输入，重新开始自动重试
    clearTimeout(retryTimer)
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => { void save() }, IDLE_MS)
    maxTimer ??= setTimeout(() => { void save() }, MAX_WAIT_MS)
  }

  function save(): Promise<boolean> {
    clearTimers()
    if (!running) running = loop().finally(() => { running = null })
    return running
  }

  async function loop(): Promise<boolean> {
    for (;;) {
      if (stopped()) return false
      if (options.hasPendingUploads()) {
        // 上传完成后图片地址会变，编辑器触发 change() 再保存
        state.waitingUpload = true
        state.status = 'dirty'
        return false
      }
      state.waitingUpload = false
      const raw = options.read()
      const current = normalizeFields(raw)
      if (state.id === null && !pendingCreate) {
        // 什么都没写（标题和正文都为空）不创建（PRD D10）
        if (!raw.title.trim() && !current.content) { state.status = 'saved'; return true }
        const body: DocumentInput = { title: current.title, content: current.content }
        if (options.parentId !== null) body.parent_id = options.parentId
        else body.category = current.category
        pendingCreate = { body, key: crypto.randomUUID() }
      }
      const changes = state.id === null ? null : diff(current)
      if (state.id !== null && !changes) { state.status = 'saved'; state.message = ''; return true }
      state.status = 'saving'
      try {
        if (state.id === null) {
          const { body, key } = pendingCreate!
          const created = await api.createDocument(body, key, options.editSession)
          pendingCreate = null
          state.id = created.id
          state.version = created.version
          saved = { title: body.title, content: body.content, category: created.category }
          options.onCreated(created)
        } else {
          const updated = await api.updateDocument(state.id, state.version, changes!, options.editSession)
          state.version = updated.version
          saved = { ...saved, ...changes }
          options.onSaved(updated)
        }
        attempts = 0
        state.message = ''
      } catch (error) {
        return fail(error)
      }
    }
  }

  function fail(error: unknown): false {
    const status = error instanceof ApiError ? error.status : 0
    state.message = error instanceof Error ? error.message : '保存失败'
    if (state.id !== null && status === 409) state.status = 'conflict'
    else if (state.id !== null && status === 404) state.status = 'deleted'
    else if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      // 明确的拒绝（如 422 超长）：等下一次修改再试；新建换一个幂等键
      pendingCreate = null
      state.status = 'invalid'
    } else if (attempts < RETRY_DELAYS.length) {
      // 网络错误、5xx：间隔 2、5、10 秒重试
      state.status = 'retrying'
      retryTimer = setTimeout(() => { void save() }, RETRY_DELAYS[attempts]!)
      attempts++
    } else {
      state.status = 'failed'
    }
    return false
  }

  /** 立即保存（完成、离开、Ctrl+S、切到后台）；结果为 true 表示已经没有未保存的修改。 */
  async function flush(): Promise<boolean> {
    if (stopped()) return false
    clearTimers()
    if (running) await running.catch(() => false)
    return save()
  }

  /**
   * 别处只改了结构（移动、改分类），版本号变了但标题和正文与上次保存的相同：接受新版本，之后的保存不会 409。
   * 返回分类的变化（页面上没改过分类时跟着改）；不能接受（内容也被改了）时返回 null，下次保存会按 409 处理。
   */
  function adopt(doc: DocumentRead): { from: string | null; to: string | null } | null {
    if (doc.id !== state.id || doc.version <= state.version) return null
    if (doc.title !== saved.title || doc.content.replace(/\r\n?/g, '\n').trimEnd() !== saved.content) return null
    const from = saved.category
    state.version = doc.version
    saved = { ...saved, category: doc.category }
    return { from, to: doc.category }
  }

  function dispose() {
    disposed = true
    clearTimers()
  }

  return { state, change, flush, adopt, dispose, retry: save }
}
