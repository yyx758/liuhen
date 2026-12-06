<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { api, type Action, type AuditEvent, type AuditSummary } from '../api'
import { localParts, proposalChanges } from '../format'
import { categoryPath, library, loadTree } from '../library'
import { refresh, state } from '../state'

type Filter = 'all' | 'pending' | 'failed' | 'cancelled' | 'documents'

const route = useRoute()
const filter = ref<Filter>(route.query.filter === 'pending' ? 'pending' : 'all')
watch(() => route.query.filter, value => { filter.value = value === 'pending' ? 'pending' : 'all' })
const thisWeek = ref(false)
const expandedId = ref<number | null>(null)
const auditEvents = ref<AuditEvent[]>([])
const related = ref<AuditEvent[]>([])
const summary = ref<AuditSummary | null>(null)
const pageLoading = ref(false)
const pageError = ref('')
const pageSize = 20
const currentPage = ref(1)
const jumpPage = ref(1)
const lastRequestedPage = ref(1)
const totalPages = ref(0)
const totalRecords = ref(0)
const anchorId = ref<number | null>(null)
const filters: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '需要确认' },
  { key: 'failed', label: '失败' },
  { key: 'cancelled', label: '已取消' },
  { key: 'documents', label: '文档' },
]
// 分类事件（新建、重命名、删除分类）也归在"文档"下，不属于某篇笔记
const DOCUMENT_EVENTS = new Set(['document_created', 'document_updated', 'document_deleted', 'category_created', 'category_renamed', 'category_deleted'])
const isDocumentEvent = (event: AuditEvent) => DOCUMENT_EVENTS.has(event.event_type)
/** 展开一组时最多列出的条数（接口上限）。 */
const GROUP_LIMIT = 100
const relatedLoading = ref(false)
// 移动笔记要显示父笔记的标题：从目录里查
onMounted(() => { void loadTree() })

const proposalTitleByAction = computed(() => {
  const result = new Map<number, string>()
  for (const event of auditEvents.value) {
    if (event.action_id !== null && event.event_type === 'proposal_created') {
      const title = titleIn(event.details, 'before')
      if (title) result.set(event.action_id, title)
    }
  }
  return result
})
const weekStart = computed(() => {
  const today = localParts(new Date(state.clockNow).toISOString())!.date
  const date = new Date(`${today}T12:00:00+08:00`)
  const weekday = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - weekday)
  return localParts(date.toISOString())!.date
})
const since = computed(() => thisWeek.value ? Math.floor(new Date(`${weekStart.value}T00:00:00+08:00`).getTime() / 1000) : undefined)
const pendingActions = computed(() => new Set(state.actions.filter(action =>
  action.status === 'pending' && new Date(action.expires_at).getTime() > state.clockNow,
).map(action => action.id)))
const pendingEvents = computed<AuditEvent[]>(() => state.actions.filter(action =>
  pendingActions.value.has(action.id) && (since.value === undefined || new Date(action.created_at).getTime() / 1000 >= since.value),
).map(action => ({
  id: -action.id, event_type: 'proposal_created', task_id: action.task_id, document_id: null,
  action_id: action.id, request_id: action.request_id || null,
  conversation_id: null, tool_call_id: null, from_status: null, to_status: 'pending',
  reason: null, details: null, created_at: action.created_at,
  subject_title: action.before.title, group_key: null,
})))
const pageCount = computed(() => filter.value === 'pending' ? Math.ceil(pendingEvents.value.length / pageSize) : totalPages.value)
const recordCount = computed(() => filter.value === 'pending' ? pendingEvents.value.length : totalRecords.value)
const events = computed(() => filter.value === 'pending'
  ? pendingEvents.value.slice((currentPage.value - 1) * pageSize, currentPage.value * pageSize)
  : auditEvents.value)
const pageNumbers = computed(() => {
  const count = pageCount.value
  if (!count) return []
  const start = Math.max(1, Math.min(currentPage.value - 2, count - 4))
  return Array.from({ length: Math.min(5, count - start + 1) }, (_, index) => start + index)
})

let pageRequest = 0
let summaryRequest = 0
async function loadPage(requestedPage = 1, resetSnapshot = false) {
  const current = ++pageRequest
  lastRequestedPage.value = requestedPage
  pageError.value = ''
  expandedId.value = null
  related.value = []
  if (resetSnapshot) anchorId.value = null
  if (filter.value === 'pending') {
    currentPage.value = Math.min(requestedPage, Math.max(1, pageCount.value))
    jumpPage.value = currentPage.value
    auditEvents.value = []
    pageLoading.value = false
    return
  }
  auditEvents.value = []
  totalPages.value = 0
  totalRecords.value = 0
  pageLoading.value = true
  try {
    const page = await api.eventPage(
      requestedPage, pageSize, since.value,
      filter.value, // 'pending' 已在上面提前返回
      anchorId.value ?? undefined,
    )
    if (current !== pageRequest) return
    auditEvents.value = page.items
    currentPage.value = page.page
    jumpPage.value = page.page
    totalPages.value = page.total_pages
    totalRecords.value = page.total
    anchorId.value = page.anchor_id
  } catch (error) {
    if (current === pageRequest) pageError.value = error instanceof Error ? error.message : '加载记录失败'
  } finally { if (current === pageRequest) pageLoading.value = false }
}
function goToPage(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > pageCount.value) {
    pageError.value = `请输入 1 到 ${pageCount.value} 之间的页数。`
    return
  }
  void loadPage(value)
}
function retryPage() {
  void loadPage(lastRequestedPage.value)
  void loadSummary()
}
async function loadSummary() {
  const current = ++summaryRequest
  summary.value = null
  try {
    const result = await api.auditSummary(since.value)
    if (current === summaryRequest) summary.value = result
  } catch (error) {
    if (current === summaryRequest) pageError.value = error instanceof Error ? error.message : '加载统计失败'
  }
}
watch([filter, thisWeek, weekStart], () => { void loadPage(1, true) }, { immediate: true })
watch([thisWeek, weekStart], () => { void loadSummary() }, { immediate: true })
watch(() => state.events[0]?.id, (id, previous) => {
  if (id !== previous) {
    void loadPage(currentPage.value, true)
    void loadSummary()
  }
})
watch(pageCount, count => {
  if (filter.value === 'pending' && currentPage.value > Math.max(1, count)) {
    currentPage.value = Math.max(1, count)
    jumpPage.value = currentPage.value
  }
})

function titleIn(details: Record<string, unknown> | null, key: string): string | null {
  const value = details?.[key]
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const title = (value as Record<string, unknown>).title
  return typeof title === 'string' ? title : null
}
function taskTitle(event: AuditEvent) {
  return event.subject_title || titleIn(event.details, 'task') || titleIn(event.details, 'before') || titleIn(event.details, 'after')
    || (event.action_id !== null ? proposalTitleByAction.value.get(event.action_id) : null)
    || state.tasks.find(task => task.id === event.task_id)?.title
    || (event.task_id !== null ? `待办 #${event.task_id}` : `笔记 #${event.document_id}`)
}
// ---------- 笔记事件（spec-library-editor 4.1） ----------

/** 审计里的笔记快照（后端 document_service._meta）：标题、分类、父笔记、正文字数，不含正文。 */
type DocMeta = { title?: string; category?: string | null; parent_id?: number | null; content_chars?: number }
function metaIn(details: Record<string, unknown> | null | undefined, key: string): DocMeta {
  const value = details?.[key]
  return value && typeof value === 'object' && !Array.isArray(value) ? value as DocMeta : {}
}
/** 分类事件 details.category 里的分类名。 */
const categoryIn = (event: AuditEvent) => typeof event.details?.category === 'string' ? event.details.category : ''
const changedIn = (event: AuditEvent) => Array.isArray(event.details?.changed) ? event.details.changed as string[] : []
/** 结构操作：move（移动）、reparent_on_delete（删除时子笔记上移）、rename_category（重命名分类）、delete_category（删除分类连同笔记）；编辑会话为 null。 */
function operationOf(event: AuditEvent): string | null {
  const operation = event.group?.operation ?? event.details?.operation
  return typeof operation === 'string' ? operation : null
}
/** 笔记 ID → 标题：先查目录，再查已加载的记录（删掉的笔记只在记录里有），都没有时显示编号。 */
const knownTitles = computed(() => {
  const titles = new Map<number, string>()
  for (const event of [...related.value, ...auditEvents.value]) {
    if (event.document_id !== null && event.subject_title && !titles.has(event.document_id)) titles.set(event.document_id, event.subject_title)
  }
  return titles
})
const noteName = (id: number) => library.items.get(id)?.title ?? knownTitles.value.get(id) ?? `笔记 #${id}`
const text = (value: unknown) => typeof value === 'string' && value ? value : '无'
const chars = (value: unknown) => typeof value === 'number' ? value.toLocaleString('zh-CN') : '—'
const parentText = (id: number | null | undefined) => id == null ? '无' : noteName(id)
/** 笔记所在位置：分类，或"分类 / 父笔记"。 */
function place(meta: DocMeta) {
  const category = meta.category || '未分类'
  return meta.parent_id == null ? category : `${category} / ${noteName(meta.parent_id)}`
}
/** 标题、分类、父笔记显示前后值，正文只显示字数变化（审计不保存正文）。 */
function changeLines(before: DocMeta, after: DocMeta, changed: string[]): string[] {
  return changed.map(field => field === 'title' ? `标题：${text(before.title)} → ${text(after.title)}`
    : field === 'category' ? `分类：${text(before.category)} → ${text(after.category)}`
    : field === 'parent_id' ? `父笔记：${parentText(before.parent_id)} → ${parentText(after.parent_id)}`
    : field === 'content' ? `正文：${chars(before.content_chars)} 字 → ${chars(after.content_chars)} 字`
    : field)
}
/** 单条文档修改事件的改动说明。 */
function documentChanges(event: AuditEvent): string[] {
  if (event.event_type !== 'document_updated') return []
  return changeLines(metaIn(event.details, 'before'), metaIn(event.details, 'after'), changedIn(event))
}
function clock(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
}
/** 起止时间：同一天"10:02–10:15"，跨天写日期。 */
function timeRange(start: string, end: string) {
  if (localParts(start)?.date !== localParts(end)?.date) return `${eventTime(start)} – ${eventTime(end)}`
  const [from, to] = [clock(start), clock(end)]
  return from === to ? from : `${from}–${to}`
}
/** 列表里一行的标题：合并的组和结构操作按 spec 4.1 显示，其余沿用逐条的说法。 */
function headline(event: AuditEvent): string {
  const title = metaIn(event.details, 'after').title ?? taskTitle(event)
  const operation = operationOf(event)
  if (operation === 'move') return `移动笔记「${title}」`
  if (operation === 'rename_category') return '重命名分类'
  if (event.group && !operation) return `${event.group.has_created ? '新建' : '编辑'}笔记「${title}」`
  return description(event)
}
/** 标题下面的说明行。 */
function summaryLines(event: AuditEvent): string[] {
  const group = event.group
  const before = metaIn(event.details, 'before')
  const after = metaIn(event.details, 'after')
  const others = (group?.document_count ?? 1) - 1
  switch (operationOf(event)) {
    case 'move': {
      // 从编辑态改分类时，同一次保存可能还带着标题、正文的修改
      const extra = changeLines(before, after, changedIn(event).filter(field => field === 'title' || field === 'content'))
      return [`从「${place(before)}」到「${place(after)}」${others ? `，连带 ${others} 篇子笔记` : ''}`, ...extra]
    }
    case 'reparent_on_delete': return others ? [`${others} 篇子笔记移到上一级`] : []
    case 'delete_category': return [`连同 ${group?.document_count ?? 0} 篇笔记一起删除`]
    case 'rename_category': {
      // 空分类改名只有一条分类事件，没有笔记
      const count = group?.document_count ?? (event.document_id === null ? 0 : 1)
      return [`「${text(before.category)}」→「${text(after.category)}」${count ? `，${count} 篇笔记` : ''}`]
    }
  }
  if (!group) return documentChanges(event)
  // 编辑会话：前值取组内最早一条的 before，后值取最新一条的 after
  const parts = [`保存 ${group.size} 次`, timeRange(group.first_at, event.created_at)]
  if (group.has_created) parts.push(`正文 ${chars(after.content_chars)} 字`)
  else {
    const first = (group.before ?? {}) as DocMeta
    const fields = group.changed.map(field => field === 'title' ? `标题（${text(first.title)} → ${text(after.title)}）`
      : field === 'category' ? `分类（${text(first.category)} → ${text(after.category)}）`
      : field === 'content' ? `正文（${chars(first.content_chars)} → ${chars(after.content_chars)} 字）`
      : field)
    if (fields.length) parts.push(`改了${fields.join('、')}`)
  }
  return [parts.join(' · ')]
}
function rowLink(event: AuditEvent): string | null {
  if (!isDocumentEvent(event)) return null
  if (operationOf(event) === 'rename_category') return categoryPath(metaIn(event.details, 'after').category ?? null)
  if (event.event_type === 'category_created') return categoryPath(categoryIn(event))
  if (event.event_type === 'document_deleted' || event.document_id === null) return null
  return `/library/${event.document_id}`
}

function description(event: AuditEvent) {
  const title = taskTitle(event)
  const labels: Record<string, string> = {
    task_created: `创建待办：${title}`,
    task_updated: `修改待办：${title}`,
    task_deleted: `删除待办：${title}`,
    proposal_created: `提出${event.details?.action_type === 'delete' ? '删除' : '修改'}：${title}`,
    proposal_replaced: `替换提案：${title}`,
    proposal_expired: `提案过期：${title}`,
    proposal_executed: `确认执行：${title}`,
    proposal_cancelled: `取消提案：${title}`,
    proposal_conflicted: `执行冲突：${title}`,
    proposal_failed: `执行失败：${title}`,
    proposal_deleted: `清理过期提案：${title}`,
    document_created: `新建笔记「${title}」`,
    document_updated: `修改笔记「${title}」`,
    document_deleted: `删除笔记「${title}」`,
    category_created: `新建分类「${categoryIn(event)}」`,
    category_renamed: `重命名分类「${text(metaIn(event.details, 'before').category)}」→「${text(metaIn(event.details, 'after').category)}」`,
    category_deleted: `删除分类「${categoryIn(event)}」`,
  }
  return labels[event.event_type] || `记录操作：${title}`
}
function actor(event: AuditEvent) {
  if (isDocumentEvent(event)) return '你'
  if (event.event_type === 'proposal_expired' || event.event_type === 'proposal_deleted') return '系统'
  if (event.event_type === 'proposal_replaced' && event.details?.manual_operation) return '你'
  if (event.event_type === 'proposal_created' || event.event_type === 'proposal_replaced') return '小记'
  if (event.event_type === 'task_created') return event.conversation_id ? '小记' : '你'
  if (event.event_type === 'proposal_executed' || event.event_type === 'proposal_cancelled' || event.event_type === 'proposal_conflicted' || event.event_type === 'proposal_failed') return '你'
  return event.details?.source === 'manual' ? '你' : event.conversation_id ? '小记' : '你'
}
function status(event: AuditEvent) {
  if (event.event_type === 'proposal_created') {
    if (event.action_id !== null && pendingActions.value.has(event.action_id)) return { label: '待确认', className: '' }
    return { label: '已提出', className: 'muted' }
  }
  if (event.event_type === 'proposal_failed' || event.event_type === 'proposal_conflicted') return { label: '失败', className: 'error' }
  if (event.event_type === 'proposal_cancelled' || event.event_type === 'proposal_expired' || event.event_type === 'proposal_replaced' || event.event_type === 'proposal_deleted') return { label: { proposal_cancelled: '已取消', proposal_expired: '已过期', proposal_replaced: '已替换', proposal_deleted: '已清理' }[event.event_type] || '已结束', className: 'muted' }
  const operation = operationOf(event)
  if (operation === 'move') return { label: '已移动', className: 'ok' }
  if (operation === 'rename_category') return { label: '已重命名', className: 'ok' }
  if (event.group?.has_created) return { label: '已创建', className: 'ok' }
  const done: Record<string, string> = { task_created: '已创建', document_created: '已创建', document_updated: '已修改', document_deleted: '已删除', category_created: '已创建', category_deleted: '已删除' }
  return { label: done[event.event_type] || '已执行', className: 'ok' }
}
function eventTime(value: string) {
  const date = new Date(value)
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date)
}
const groupRows = computed(() => [...related.value].sort((a, b) => a.id - b.id))
function relatedEvents(event: AuditEvent) {
  return related.value.filter(other => other.id !== event.id && (
    event.action_id !== null && other.action_id === event.action_id
    || event.request_id !== null && other.request_id === event.request_id
  )).sort((a, b) => a.id - b.id)
}
async function openRow(event: AuditEvent) {
  if (expandedId.value === event.id) { expandedId.value = null; return }
  expandedId.value = event.id
  related.value = []
  const group = event.group
  if (!group && event.action_id === null && event.request_id === null) return
  relatedLoading.value = true
  try {
    const rows = await api.events(group
      // 合并的一组：取出逐条记录，时间筛选与列表相同（spec 1.6：先筛选再分组）
      ? { limit: GROUP_LIMIT, groupKey: group.key, since: since.value }
      : {
          limit: 100,
          actionId: event.action_id ?? undefined,
          requestId: event.action_id === null ? event.request_id ?? undefined : undefined,
        })
    if (expandedId.value === event.id) related.value = rows
  } catch (error) { if (expandedId.value === event.id) pageError.value = error instanceof Error ? error.message : '加载相关记录失败' }
  finally { if (expandedId.value === event.id) relatedLoading.value = false }
}
function pendingAction(event: AuditEvent): Action | undefined {
  if (event.event_type !== 'proposal_created' || event.action_id === null || !pendingActions.value.has(event.action_id)) return undefined
  return state.actions.find(action => action.id === event.action_id)
}
function proposalChangesFor(event: AuditEvent) {
  const action = pendingAction(event)
  return action ? proposalChanges(action) : []
}
async function decide(event: AuditEvent, decision: 'confirm' | 'cancel') {
  const action = pendingAction(event)
  if (!action || state.busy) return
  state.busy = true
  state.error = ''
  try {
    const result = await (decision === 'confirm' ? api.confirm(action.id) : api.cancel(action.id))
    state.toast = result.status === 'executed' ? '提案已执行，任务已更新。' : result.status === 'cancelled' ? '提案已取消。' : `提案状态：${result.status}`
    await refresh()
  } catch (error) { state.error = error instanceof Error ? error.message : '操作失败' }
  finally { state.busy = false }
}
</script>

<template>
  <main class="audit-page page">
    <div class="audit-heading"><h1>留痕</h1><p>每一次任务、笔记操作和提案流转，都有记录可查。</p></div>
    <div class="audit-metrics" aria-label="操作概览">
      <div><strong>{{ summary?.total ?? '—' }}</strong><span>操作记录</span></div>
      <div><strong>{{ summary?.proposals ?? '—' }}</strong><span>提案 · 确认 {{ summary?.executed ?? '—' }} / 取消 {{ summary?.cancelled ?? '—' }} / 过期 {{ summary?.expired ?? '—' }}</span></div>
      <div><strong>{{ summary?.failures ?? '—' }}</strong><span>失败与冲突</span></div>
      <div><strong>{{ summary?.requests ?? '—' }}</strong><span>关联请求</span></div>
    </div>
    <div class="audit-filters" aria-label="筛选操作记录">
      <button v-for="item in filters" :key="item.key" type="button" :class="{ active: filter === item.key }" :aria-pressed="filter === item.key" @click="filter = item.key">{{ item.label }}</button>
      <span class="audit-filter-spacer" />
      <button type="button" :class="{ active: thisWeek }" :aria-pressed="thisWeek" @click="thisWeek = !thisWeek">{{ thisWeek ? '本周 ✓' : '本周' }}</button>
    </div>
    <div v-if="pageError" class="notice error" role="alert">{{ pageError }}<span><button type="button" @click="retryPage">重试</button><button type="button" aria-label="关闭提示" @click="pageError = ''">×</button></span></div>
    <div class="audit-list">
      <div v-for="event in events" :key="event.id" class="audit-entry">
        <div class="audit-row" :class="{ expanded: expandedId === event.id }">
          <time :datetime="event.created_at">{{ eventTime(event.created_at) }}</time>
          <span class="audit-actor" :class="{ ai: actor(event) === '小记' }">{{ actor(event) }}</span>
          <span class="audit-description">
            <RouterLink v-if="rowLink(event)" :to="rowLink(event)!">{{ headline(event) }}</RouterLink>
            <template v-else>{{ headline(event) }}</template>
            <span v-for="line in summaryLines(event)" :key="line" class="audit-change-line">{{ line }}</span>
          </span>
          <span class="audit-status" :class="status(event).className">{{ status(event).label }}</span>
          <button v-if="event.group" type="button" class="audit-trace" :aria-expanded="expandedId === event.id" @click="openRow(event)">{{ expandedId === event.id ? '收起' : '展开' }}</button>
          <span v-else-if="isDocumentEvent(event)" />
          <button v-else type="button" class="audit-trace" :aria-expanded="expandedId === event.id" @click="openRow(event)">{{ expandedId === event.id ? '收起' : pendingAction(event) ? '处理' : '轨迹' }}</button>
        </div>
        <div v-if="expandedId === event.id && event.group" class="audit-detail">
          <div class="audit-group-rows">
            <div v-for="other in groupRows" :key="other.id">
              <time :datetime="other.created_at">{{ eventTime(other.created_at) }}</time>
              <span>{{ description(other) }}<span v-for="change in documentChanges(other)" :key="change" class="audit-change-line">{{ change }}</span></span>
            </div>
          </div>
          <p v-if="relatedLoading" class="audit-group-note">正在加载逐条记录…</p>
          <p v-else-if="groupRows.length && groupRows.length < event.group.size" class="audit-group-note">只列出最近 {{ groupRows.length }} 条，这一组共 {{ event.group.size }} 条。</p>
        </div>
        <div v-else-if="expandedId === event.id" class="audit-detail">
          <div v-if="pendingAction(event)" class="audit-decision">
            <div class="audit-decision-head"><strong>{{ pendingAction(event)?.action_type === 'delete' ? '删除待办' : '修改待办' }} · {{ pendingAction(event)?.before.title }}</strong><span>{{ eventTime(pendingAction(event)!.expires_at) }} 前有效</span></div>
            <p>{{ pendingAction(event)?.action_type === 'delete' ? '确认后才会删除这条待办。' : '确认后才会写入以下修改。' }}</p>
            <div v-for="change in proposalChangesFor(event)" :key="change.label" class="audit-change"><span>{{ change.label }}</span><div class="diff-columns"><div class="diff-col"><span class="tiny">修改前</span><b>{{ change.before }}</b></div><span class="diff-arrow">→</span><div class="diff-col new"><span class="tiny">修改后</span><b>{{ change.after }}</b></div></div></div>
            <div class="diff-actions"><button class="solid" type="button" :disabled="state.busy" @click="decide(event, 'confirm')">{{ pendingAction(event)?.action_type === 'delete' ? '确认删除' : '确认修改' }}</button><button class="outline" type="button" :disabled="state.busy" @click="decide(event, 'cancel')">保持原样</button></div>
          </div>
          <div class="audit-trace-meta"><span v-if="event.id > 0">记录 #{{ event.id }}</span><span v-if="event.task_id !== null">待办 #{{ event.task_id }}</span><span v-if="event.document_id !== null">笔记 #{{ event.document_id }}</span><span v-if="event.action_id !== null">提案 #{{ event.action_id }}</span></div>
          <p v-if="event.reason" class="audit-reason">{{ event.reason }}</p>
          <div class="audit-trace-lines">
            <div v-if="event.request_id"><b>请求 ID</b><span>{{ event.request_id }}</span></div>
            <div v-if="event.conversation_id"><b>对话 ID</b><span>{{ event.conversation_id }}</span></div>
            <div v-if="event.tool_call_id"><b>工具调用 ID</b><span>{{ event.tool_call_id }}</span></div>
            <div v-if="event.from_status || event.to_status"><b>状态变化</b><span>{{ event.from_status || '—' }} → {{ event.to_status || '—' }}</span></div>
          </div>
          <details v-if="event.details && Object.keys(event.details).length"><summary>查看记录数据</summary><pre>{{ JSON.stringify(event.details, null, 2) }}</pre></details>
          <div v-if="relatedEvents(event).length" class="audit-related"><b>相关记录</b><div v-for="other in relatedEvents(event)" :key="other.id">{{ eventTime(other.created_at) }} · {{ description(other) }}</div></div>
        </div>
      </div>
      <div v-if="!events.length" class="audit-empty">{{ pageLoading || filter === 'pending' && state.loading ? '正在加载记录…' : pageError ? '加载失败，请重试。' : '当前筛选下没有操作记录。' }}</div>
      <div v-if="pageCount" class="audit-pagination" aria-label="操作记录分页">
        <span class="audit-page-total">共 {{ recordCount }} 条 · 第 {{ currentPage }} / {{ pageCount }} 页</span>
        <button type="button" class="outline" :disabled="pageLoading || currentPage <= 1" @click="goToPage(currentPage - 1)">上一页</button>
        <button v-for="number in pageNumbers" :key="number" type="button" class="audit-page-number" :class="{ active: currentPage === number }" :aria-label="`第 ${number} 页`" :aria-current="currentPage === number ? 'page' : undefined" :disabled="pageLoading" @click="goToPage(number)">{{ number }}</button>
        <button type="button" class="outline" :disabled="pageLoading || currentPage >= pageCount" @click="goToPage(currentPage + 1)">下一页</button>
        <form class="audit-page-jump" @submit.prevent="goToPage(jumpPage)"><label for="audit-jump-page">跳至</label><input id="audit-jump-page" v-model.number="jumpPage" type="number" min="1" :max="pageCount" step="1" required aria-label="跳转页数" /><span>页</span><button type="submit" class="outline" :disabled="pageLoading">跳转</button></form>
      </div>
    </div>
  </main>
</template>
