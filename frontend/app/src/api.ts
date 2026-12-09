export type Task = {
  id: number
  title: string
  priority: 'low' | 'medium' | 'high'
  start_at: string | null
  end_at: string | null
  duration_minutes: number | null
  due_at: string | null
  status: 'todo' | 'done'
  version: number
  /** 提前多少分钟提醒；null 表示不提醒，0 表示准时。 */
  remind_before_minutes: number | null
  created_by_agent?: boolean
}

export type TaskInput = Pick<Task, 'title' | 'priority' | 'start_at' | 'duration_minutes' | 'due_at' | 'remind_before_minutes'>
export type TaskUpdate = Partial<Pick<Task, 'title' | 'priority' | 'start_at' | 'duration_minutes' | 'due_at' | 'status' | 'remind_before_minutes'>>

export type Action = {
  id: number
  task_id: number
  action_type: 'update' | 'delete'
  before: Task
  after: Task | null
  status: 'pending' | 'executed' | 'cancelled' | 'expired' | 'conflicted' | 'replaced' | 'failed'
  created_at: string
  expires_at: string
  request_id?: string | null
}

export type AuditEvent = {
  id: number
  event_type: string
  /** 文档事件没有任务，task_id 为 null，document_id 有值。 */
  task_id: number | null
  document_id: number | null
  action_id: number | null
  request_id: string | null
  conversation_id: string | null
  tool_call_id: string | null
  from_status: string | null
  to_status: string | null
  reason: string | null
  details: Record<string, unknown> | null
  created_at: string
  subject_title: string | null
  /** 编辑会话 ID，或一次改到多篇笔记的操作 ID；任务和提案事件为空。 */
  group_key: string | null
  /** 按组分页（grouped）时一组的汇总；组内只有一条时为空。 */
  group?: AuditGroup | null
}

/** 留痕页合并显示的一组（spec-library-editor 1.6、4.1）。所在的 AuditEvent 代表这一组。 */
export type AuditGroup = {
  key: string
  size: number
  first_at: string
  document_count: number
  operation: 'move' | 'reparent_on_delete' | 'rename_category' | null
  has_created: boolean
  before: Record<string, unknown> | null
  changed: string[]
}

export type AuditSummary = {
  total: number
  proposals: number
  executed: number
  cancelled: number
  expired: number
  failures: number
  requests: number
}

export type AuditEventPage = {
  items: AuditEvent[]
  page: number
  page_size: number
  total: number
  total_pages: number
  anchor_id: number | null
}

export type EventQuery = {
  limit?: number
  beforeId?: number
  actionId?: number
  requestId?: string
  since?: number
  category?: AuditCategory
  groupKey?: string
}

export type AuditCategory = 'all' | 'failed' | 'cancelled' | 'documents'

export type CurrentUser = {
  id: number
  username: string
  email: string | null
  /** 邮箱是否已通过验证码验证；只有已验证的邮箱能找回密码。 */
  email_verified: boolean
  /** 是否接收提醒邮件；邮箱未验证时无论开关都不发。 */
  email_reminders: boolean
  role: 'user' | 'admin'
  must_change_password: boolean
  created_at: string
  /** 今日对话用量；limit 为 null 表示不限量（管理员）。 */
  chat_usage?: { today: number; limit: number | null } | null
}

export type UserStatus = 'pending' | 'active' | 'rejected' | 'disabled'

/** 页面内通知；missed 表示提醒到点时服务不可用、超过 1 小时才处理。 */
export type AppNotification = {
  id: number
  kind: 'reminder' | 'missed'
  task_id: number
  task_title: string
  task_time: string
  created_at: string
  read_at: string | null
}

/** 发送验证码成功：expires_in 秒内有效，resend_after 秒后可以重新获取。 */
export type EmailCodeSent = { expires_in: number; resend_after: number }

export type LoginSession = {
  id: number
  created_at: string
  last_seen_at: string
  ip: string | null
  user_agent: string | null
  current: boolean
}

export type OwnEvent = { id: number; event_type: string; ip: string | null; created_at: string }

export type AdminUser = {
  id: number
  username: string
  email: string | null
  email_verified: boolean
  role: 'user' | 'admin'
  status: UserStatus
  must_change_password: boolean
  created_at: string
  last_login_at: string | null
  reviewed_at: string | null
  status_reason: string | null
  daily_chat_limit: number | null
  chat_limit: number | null
  chat_today: number
  chat_week: number
  chat_days?: number[] | null
}

export type AdminUserPage = {
  items: AdminUser[]
  total: number
  page: number
  page_size: number
  counts: Record<UserStatus | 'all', number>
  chat_today: number
  chat_week: number
  default_chat_limit: number
}

export type AccountEvent = {
  id: number
  event_type: string
  target_user_id: number
  actor_user_id: number | null
  target_username: string | null
  actor_username: string | null
  reason: string | null
  details: Record<string, unknown> | null
  created_at: string
}

export type AccountEventGroup = 'all' | 'review' | 'account' | 'login'

const BASE = import.meta.env.VITE_API_BASE_URL || ''

export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// 会话失效（401）时的统一处理（跳转登录页）；由 main.ts 注册，避免这里直接依赖路由。
let authErrorHandler: ((error: ApiError) => void) | null = null
export function onAuthError(handler: (error: ApiError) => void) { authErrorHandler = handler }

type RequestOptions = RequestInit & { /** 登录、获取当前用户等接口自己处理 401，不触发统一跳转。 */ handleAuthError?: boolean }

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${BASE}${path}`, {
      ...init,
      // 会话令牌在 HttpOnly Cookie 中，由浏览器自动携带；前端代码读不到也不保存令牌。
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...init.headers },
    })
  } catch {
    throw new Error('无法连接后端，请确认 FastAPI 已启动。')
  }
}

/** 把非 2xx 响应转换为错误；401 时触发统一的登录跳转。 */
async function failure(response: Response, handleAuthError: boolean): Promise<Error> {
  const body = await response.json().catch(() => null)
  const detail = body?.detail
  // 反向代理连不上后端时也返回 502/503，但没有后端的 detail；后端自己返回的 502/503（如邮件发送失败）带 detail。
  if ((response.status === 502 || response.status === 503) && typeof detail !== 'string') {
    return new Error('无法连接后端，请确认 FastAPI 已启动。')
  }
  let message: string | null = null
  if (typeof detail === 'string') message = detail
  // Pydantic 自定义校验的消息带 "Value error, " 前缀，去掉后只留给用户看的说明
  else if (Array.isArray(detail)) message = detail.map((item: { msg?: string }) => item.msg?.replace(/^Value error, /, '')).join('；')
  const error = new ApiError(message || `请求失败（HTTP ${response.status}）`, response.status)
  if (handleAuthError && response.status === 401) authErrorHandler?.(error)
  return error
}

async function request<T>(path: string, { handleAuthError = true, ...init }: RequestOptions = {}): Promise<T> {
  const response = await send(path, init)
  if (!response.ok) throw await failure(response, handleAuthError)
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

/** 服务端根据本轮实际读过的片段生成的来源卡片（不是模型写的链接）。 */
export type DocumentSource = { document_id: number; title: string; heading_path: string[]; quote: string }

export type ChatReply = {
  answer: string
  conversation_id: string
  request_id: string
  sources: DocumentSource[]
  /** answer 的显示版本，引用处带 ⟦N⟧ 占位；没有来源时为 null。 */
  cited_answer?: string | null
}

export type DocumentSummary = {
  id: number
  title: string
  category: string | null
  parent_id: number | null
  excerpt: string
  content_chars: number
  version: number
  created_at: string
  updated_at: string
}

export type OutlineItem = { section_seq: number; heading_path: string[]; chars: number }

/** 正文里的互链；document_ids 按最近更新排序，未解析时为空。 */
export type DocumentLink = { text: string; title: string; heading: string | null; document_ids: number[] }

/** 目录用的元数据，不含正文（GET /documents/tree）。 */
export type DocumentTreeItem = {
  id: number
  title: string
  category: string | null
  parent_id: number | null
  version: number
  created_at: string
  updated_at: string
}

/** 用户的分类，含还没有笔记的空分类（GET /documents/categories，资料库改版 PRD D15 v0.5）。 */
export type CategoryRead = { name: string; created_at: string }

/** 一次请求里被连带修改的其他笔记：子树改分类、删除时上移、重命名分类。 */
export type DocumentChanges = { related: DocumentTreeItem[] }

export type DocumentRead = DocumentSummary & {
  content: string
  outline: OutlineItem[]
  links: DocumentLink[]
  /** PATCH 时被连带修改的子孙笔记 */
  related?: DocumentTreeItem[]
}

/** 新建子笔记时不传 category，由后端取父笔记的分类。 */
export type DocumentInput = { title: string; category?: string | null; content: string; parent_id?: number | null }

/** 修改时只发改动的字段；parent_id 显式传 null 表示移到分类顶层。 */
export type DocumentChange = Partial<DocumentInput>

function editSessionHeader(editSession?: string): Record<string, string> {
  return editSession ? { 'X-Edit-Session': editSession } : {}
}

export type SearchHit = {
  document_id: number
  title: string
  category: string | null
  chunk_id: number
  heading_path: string[]
  snippet: string
  matched_queries: string[]
  is_heading_only: boolean
  updated_at: string
}

export type DocumentSearchGroup = { document: DocumentSummary; hits: SearchHit[] }

export type ImageRead = {
  id: string
  url: string
  content_type: string
  byte_size: number
  original_name: string | null
  reused: boolean
}

/** 本站图片地址加上 API 基础地址（开发环境经 Vite 代理时 BASE 为空，原样返回）。 */
export function imageUrl(path: string): string { return `${BASE}${path}` }

/**
 * /chat/stream 的过程事件：delta 是回复预览，tool 表示开始调用某个工具（此前的预览作废），
 * compacting 表示本轮开始前正在把较早的对话整理成摘要（docs/prd/prd-context.md D12）。
 */
export type ChatProgress = { event: 'delta'; text: string } | { event: 'tool'; name: string } | { event: 'compacting' }

/**
 * 以 SSE 发送一轮对话。EventSource 只支持 GET，这里用 fetch 读取响应体并自行按空行切分事件。
 * 过程事件交给 onProgress；返回 done 事件中已保存的最终回复，error 事件或连接中断时抛错。
 */
async function chatStream(
  userText: string, requestId: string, conversationId: string | null,
  onProgress: (progress: ChatProgress) => void,
): Promise<ChatReply> {
  const response = await send('/chat/stream', {
    method: 'POST',
    body: JSON.stringify({ user_text: userText, request_id: requestId, conversation_id: conversationId }),
  })
  if (!response.ok) throw await failure(response, true)
  if (!response.body) throw new Error('浏览器不支持流式读取')

  const reader = response.body.getReader()
  // stream: true 让解码器保留被切断在两个分片之间的多字节字符（如中文），等下一片到达再拼。
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        let event = 'message'
        let data = ''
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data += line.slice(5).trim()
        }
        if (!data) continue
        const payload = JSON.parse(data)
        if (event === 'done') return payload as ChatReply
        if (event === 'error') throw new Error(payload.detail || '本轮对话处理失败，请用原请求重试')
        if (event === 'delta') onProgress({ event: 'delta', text: payload.text })
        else if (event === 'tool') onProgress({ event: 'tool', name: payload.name })
        else if (event === 'compacting') onProgress({ event: 'compacting' })
      }
    }
  } finally {
    // 提前返回或出错时释放连接；服务端只会停止推送，本轮仍会执行完并保存。
    reader.cancel().catch(() => undefined)
  }
  throw new Error('连接中断，回复可能仍在生成，请用原请求重试')
}

export const api = {
  me: () => request<CurrentUser>('/auth/me', { handleAuthError: false }),
  login: (account: string, password: string, remember: boolean) => request<CurrentUser>('/auth/login', {
    method: 'POST', body: JSON.stringify({ account, password, remember }), handleAuthError: false,
  }),
  logout: () => request<void>('/auth/logout', { method: 'POST', handleAuthError: false }),
  registerEmailCode: (email: string) => request<EmailCodeSent>('/auth/register/email-code', {
    method: 'POST', body: JSON.stringify({ email }), handleAuthError: false,
  }),
  register: (username: string, password: string, email: string, code: string) => request<{ username: string; status: UserStatus }>('/auth/register', {
    method: 'POST', body: JSON.stringify({ username, password, email, code }), handleAuthError: false,
  }),
  passwordResetEmailCode: (email: string) => request<EmailCodeSent>('/auth/password-reset/email-code', {
    method: 'POST', body: JSON.stringify({ email }), handleAuthError: false,
  }),
  resetPassword: (email: string, code: string, newPassword: string) => request<void>('/auth/password-reset', {
    method: 'POST', body: JSON.stringify({ email, code, new_password: newPassword }), handleAuthError: false,
  }),
  ownEmailCode: (email: string, currentPassword: string) => request<EmailCodeSent>('/auth/me/email-code', {
    method: 'POST', body: JSON.stringify({ email, current_password: currentPassword }),
  }),
  /** email 为 null 表示清除邮箱，此时不需要验证码。 */
  changeEmail: (email: string | null, code: string | null, currentPassword: string) => request<CurrentUser>('/auth/me', {
    method: 'PATCH', body: JSON.stringify({ email, code, current_password: currentPassword }),
  }),
  setPreferences: (emailReminders: boolean) => request<CurrentUser>('/auth/me/preferences', {
    method: 'PATCH', body: JSON.stringify({ email_reminders: emailReminders }),
  }),
  notifications: (limit = 20) => request<AppNotification[]>(`/notifications?limit=${limit}`),
  unreadNotifications: () => request<{ count: number }>('/notifications/unread-count'),
  readNotification: (id: number) => request<void>(`/notifications/${id}/read`, { method: 'POST' }),
  readAllNotifications: () => request<void>('/notifications/read-all', { method: 'POST' }),
  sessions: () => request<LoginSession[]>('/auth/sessions'),
  revokeSession: (id: number) => request<void>(`/auth/sessions/${id}`, { method: 'DELETE' }),
  revokeOtherSessions: () => request<{ revoked: number }>('/auth/sessions/revoke-others', { method: 'POST' }),
  ownEvents: () => request<OwnEvent[]>('/auth/events'),
  adminUsers: (status: UserStatus | 'all', q: string, page = 1, pageSize = 100) => {
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
    if (status !== 'all') params.set('status', status)
    if (q.trim()) params.set('q', q.trim())
    return request<AdminUserPage>(`/admin/users?${params}`)
  },
  adminUser: (id: number) => request<AdminUser>(`/admin/users/${id}`),
  setChatLimit: (id: number, limit: number | null) => request<AdminUser>(`/admin/users/${id}`, {
    method: 'PATCH', body: JSON.stringify({ daily_chat_limit: limit }),
  }),
  pendingUserCount: () => request<{ count: number }>('/admin/users/pending-count'),
  approveUser: (id: number) => request<AdminUser>(`/admin/users/${id}/approve`, { method: 'POST' }),
  rejectUser: (id: number, reason: string) => request<AdminUser>(`/admin/users/${id}/reject`, {
    method: 'POST', body: JSON.stringify({ reason: reason || null }),
  }),
  disableUser: (id: number, reason: string) => request<AdminUser>(`/admin/users/${id}/disable`, {
    method: 'POST', body: JSON.stringify({ reason: reason || null }),
  }),
  enableUser: (id: number) => request<AdminUser>(`/admin/users/${id}/enable`, { method: 'POST' }),
  resetUserPassword: (id: number) => request<{ temporary_password: string }>(`/admin/users/${id}/reset-password`, { method: 'POST' }),
  deleteUser: (id: number) => request<void>(`/admin/users/${id}`, { method: 'DELETE' }),
  accountEvents: ({ userId, group = 'all', beforeId, limit = 50 }: { userId?: number; group?: AccountEventGroup; beforeId?: number; limit?: number } = {}) => {
    const params = new URLSearchParams({ group, limit: String(limit) })
    if (userId !== undefined) params.set('user_id', String(userId))
    if (beforeId !== undefined) params.set('before_id', String(beforeId))
    return request<AccountEvent[]>(`/admin/account-events?${params}`)
  },
  changePassword: (oldPassword: string, newPassword: string) => request<void>('/auth/password', {
    method: 'POST', body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }), handleAuthError: false,
  }),
  tasks: () => request<Task[]>('/tasks'),
  createTask: (input: TaskInput, key: string) => request<Task>('/tasks', {
    method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input),
  }),
  updateTask: (id: number, version: number, input: TaskUpdate) => request<Task>(`/tasks/${id}`, {
    method: 'PATCH', headers: { 'If-Match': String(version) }, body: JSON.stringify(input),
  }),
  deleteTask: (id: number, version: number) => request<void>(`/tasks/${id}`, {
    method: 'DELETE', headers: { 'If-Match': String(version) },
  }),
  action: (id: number) => request<Action>(`/actions/${id}`),
  pendingActions: () => request<Action[]>('/actions/pending'),
  conversationActions: (conversationId: string) => request<Action[]>(`/actions/conversations/${encodeURIComponent(conversationId)}`),
  confirm: (id: number) => request<Action>(`/actions/${id}/confirm`, { method: 'POST' }),
  cancel: (id: number) => request<Action>(`/actions/${id}/cancel`, { method: 'POST' }),
  deleteExpired: (id: number) => request<void>(`/actions/${id}`, { method: 'DELETE' }),
  events: ({ limit = 20, beforeId, actionId, requestId, since, category, groupKey }: EventQuery = {}) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (beforeId !== undefined) params.set('before_id', String(beforeId))
    if (actionId !== undefined) params.set('action_id', String(actionId))
    if (requestId !== undefined) params.set('request_id', requestId)
    if (since !== undefined) params.set('since', String(since))
    if (category && category !== 'all') params.set('category', category)
    if (groupKey !== undefined) params.set('group_key', groupKey)
    return request<AuditEvent[]>(`/audit/events?${params}`)
  },
  /** 留痕页用：同一编辑会话、同一次批量操作的事件合并成一行（grouped=true）。 */
  eventPage: (page: number, pageSize: number, since?: number, category: AuditCategory = 'all', anchorId?: number) => {
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize), category, grouped: 'true' })
    if (since !== undefined) params.set('since', String(since))
    if (anchorId !== undefined) params.set('anchor_id', String(anchorId))
    return request<AuditEventPage>(`/audit/events/page?${params}`)
  },
  auditSummary: (since?: number) => request<AuditSummary>(`/audit/summary${since === undefined ? '' : `?since=${since}`}`),
  chatStream,
  searchDocuments: (q: string, category?: string | null) => {
    const params = new URLSearchParams({ q })
    if (category) params.set('category', category)
    return request<DocumentSearchGroup[]>(`/documents/search?${params}`)
  },
  documentTree: () => request<DocumentTreeItem[]>('/documents/tree'),
  documentCategories: () => request<CategoryRead[]>('/documents/categories'),
  createCategory: (name: string) => request<CategoryRead>('/documents/categories', { method: 'POST', body: JSON.stringify({ name }) }),
  deleteCategory: (name: string, documents: number) => request<void>(`/documents/categories?name=${encodeURIComponent(name)}&documents=${documents}`, { method: 'DELETE' }),
  renameCategory: (oldName: string, newName: string) => request<DocumentChanges>('/documents/categories/rename', {
    method: 'POST', body: JSON.stringify({ old_name: oldName, new_name: newName }),
  }),
  document: (id: number) => request<DocumentRead>(`/documents/${id}`),
  createDocument: (input: DocumentInput, key: string, editSession?: string) => request<DocumentSummary>('/documents', {
    method: 'POST', headers: { 'Idempotency-Key': key, ...editSessionHeader(editSession) }, body: JSON.stringify(input),
  }),
  updateDocument: (id: number, version: number, input: DocumentChange, editSession?: string) => request<DocumentRead>(`/documents/${id}`, {
    method: 'PATCH', headers: { 'If-Match': String(version), ...editSessionHeader(editSession) }, body: JSON.stringify(input),
  }),
  deleteDocument: (id: number, version: number) => request<DocumentChanges>(`/documents/${id}`, {
    method: 'DELETE', headers: { 'If-Match': String(version) },
  }),
  /** 请求体就是文件本身；后端按文件头判断格式，Content-Type 只需不是 JSON。 */
  uploadImage: (file: File) => request<ImageRead>(`/documents/images?${new URLSearchParams({ name: file.name.slice(0, 255) })}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  }),
  deleteConversation: (conversationId: string) => request<void>(`/chat/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
  }),
}
