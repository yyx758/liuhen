# 留痕（liuhen）后端

## 项目背景

留痕是面向个人的任务管理 AI Agent。用户用自然语言描述任务，Agent 负责理解时间、查询任务和发起操作；后端负责校验、持久化、并发控制与操作留痕。项目优先保证结果可靠、过程可追溯，并能通过测评复现和比较版本表现。

当前后端实现任务管理、任务提醒和个人资料库。Vue 前端位于 `frontend/app/`，已接入任务、对话、提案、审计、通知和资料库 API。偏好管理仍是后续方向。

## 已实现的能力

| 模块 | 当前能力 |
| --- | --- |
| 任务 | 创建、查询；开始时间和截止时间独立，时长可选；待办之间开始时间不能相同、时间段不能重叠 |
| Agent | 多轮对话；调用创建、查询任务和读取提案工具；修改与删除只生成待确认提案 |
| 提案 | 独立的查询、确认、取消 API；前端可按当前待确认或会话读取提案；版本冲突、替换、过期和可判定执行失败有明确状态 |
| 可靠性 | Chat 请求与直接创建的幂等处理、同一会话并发保护、确认与取消的事务竞争 |
| 资料库 | Markdown 笔记的新建、编辑、删除，分类与子笔记、移动、重命名分类；图片上传；关键词搜索；Agent 用只读工具检索和阅读笔记，回复附带来源 |
| 留痕 | 对话与工具过程持久化；业务操作写入只追加的审计日志；笔记的自动保存按编辑会话合并显示 |
| 流式输出 | `POST /chat/stream` 以 SSE 推送工具状态与回复预览，最终回复与持久化结果一致；客户端断开不中断本轮 |
| 上下文管理 | 稳定的请求前缀以复用模型的前缀缓存；已完成轮次的长工具结果换成占位；历史超过上限时把最早的轮次折叠进会话摘要，摘要失败时本轮降级；每轮记录模型用量与缓存命中 |
| 测评 | 53 条场景（含跨用户隔离、任务提醒、资料库检索与多跳、约 100 篇笔记的大库、长对话与摘要折叠）、隔离数据库、固定测评时间点、业务规则评分、LLM 回复裁判和人工抽样校准；另有不调用模型的离线检索评测 |

## 项目架构

后端使用 Python、FastAPI、Pydantic、SQLAlchemy 和 PostgreSQL。模型请求通过 HTTP 发送，`.env` 使用 `python-dotenv` 读取。

账号与数据归属：`users` 表包含唯一用户名、可选唯一邮箱、密码哈希、角色、状态（`pending`/`active`/`rejected`/`disabled`）、审核信息和创建／更新时间。任务、提案、会话、对话轮次、幂等记录和操作留痕都带 `user_id`，每个用户只能读写自己的数据；他人的任务、提案、会话按不存在处理（404），他人用过的 `request_id`、`Idempotency-Key` 返回 409 且不回放内容；待办时间冲突只在同一用户内判断。当前用户来自登录会话，见下文"登录与账号"。

### 登录与账号

- 密码只保存 Argon2id 哈希。登录成功后在 `user_sessions` 记录会话，浏览器拿到 HttpOnly、SameSite=Lax 的 `liuhen_session` Cookie；数据库只存令牌的 SHA-256。勾选"保持登录"时会话 7 天有效，否则 12 小时无操作即失效；每个用户最多保留 10 个会话，过期会话由后台循环每分钟清理。
- 只有状态为 `active` 的账号能登录；账号不存在与密码错误返回同一提示，密码正确时才告知待审核、已拒绝、已停用。同一 IP 每分钟最多 10 次登录，同一账号连续失败 5 次锁定 15 分钟（进程内计数，单实例部署适用）。
- 带会话 Cookie 的写请求（以及登录请求）必须带允许的 `Origin` 头，否则返回 403；允许来源由 `allowed_origins`（或 `LIUHEN_ALLOWED_ORIGINS`）配置。本地用 http 访问时把 `cookie_secure` 设为 `false`。
- 业务接口依赖 `CurrentUserId`：未登录返回 401，管理员重置密码后、修改密码前返回 403。所有接口的错误格式都是 `{"detail": "提示文字"}`，不带错误码。
- 邮箱验证码（`docs/prd/prd-email-verification.md`）：6 位数字，经 SMTP（SSL）同步发送，10 分钟有效；数据库 `email_verification_codes` 只存 SHA-256。同一邮箱 60 秒冷却、每小时 5 次，同一 IP 每小时 10 次；重新获取会作废同一目标的旧码，输错 5 次作废。发信失败返回 502、未配置 SMTP 返回 503，这次的验证码不入库。`users.email_verified_at` 记录邮箱是否已验证。
- 注册（`POST /auth/register`，同一 IP 每小时 5 次）需要邮箱和注册验证码（`POST /auth/register/email-code`），之后账号为 `pending`，管理员通过后才能登录。管理员接口在 `/admin/*`（依赖 `AdminUser`，普通用户 403）：账号列表、审核通过/拒绝、停用/启用（停用立即吊销会话）、重置密码、删除待审核或已拒绝账号、查看账号事件。管理员不能停用或重置自己；停用时同时锁住操作者，保证始终有一个正常的管理员。
- 邮箱找回密码：`POST /auth/password-reset/email-code` 只给邮箱已验证、状态正常的账号发信，但对任何邮箱都返回同样的成功响应（按邮箱的频率限制也静默处理），不暴露账号是否存在；`POST /auth/password-reset` 凭验证码设置新密码，同时吊销该账号全部会话、解除登录锁定。邮箱未验证的账号仍由管理员重置。
- 个人设置：`POST /auth/me/email-code` 向新邮箱（或尚未验证的当前邮箱）发验证码，`PATCH /auth/me` 凭验证码修改或验证邮箱、留空清除（都需当前密码）、`/auth/sessions` 在线设备与下线、`GET /auth/events` 最近 30 天的登录与密码事件。除 `GET /auth/me`、`POST /auth/password` 外，这些接口在强制改密期间同样返回 403。
- 账号事件 `account_events` 只追加，与账号变更同一事务提交：注册、审核、停用/启用、删除、改密/重置、改邮箱、角色变更、登录成功/失败/锁定、下线设备。账号不存在的登录失败不入表；`target_user_id`、`actor_user_id` 不加外键，账号删除后记录仍保留，命令行操作的 `actor_user_id` 为空。
- 每日对话上限：普通用户每个 UTC+08:00 自然日最多新建 `daily_chat_limit` 轮对话（为空时取 `default_daily_chat_limit` / `LIUHEN_DEFAULT_DAILY_CHAT_LIMIT`，默认 50），超出时 `POST /chat` 返回 429；管理员不受限制但照常计数。检查在 `acquire_turn` 新建轮次的同一事务里进行，先锁用户行，并发请求不能突破上限；同一 `request_id` 重试不计数。删除会话时被删轮次的创建时间保留在 `deleted_chat_requests.turn_created_at`，用量统计两处相加，删除会话不能重置用量。`/auth/me` 返回 `chat_usage`；管理员列表与详情返回今日、近 7 天用量，`PATCH /admin/users/{id}` 调整单个用户的上限（`null` 恢复默认）。
- 任务提醒（`docs/prd/prd-reminder.md`）：任务的 `remind_before_minutes`（0–10080，空为不提醒）按开始时间、没有时按截止时间计算提醒时间，提醒状态存在 `task_reminders`（每个任务最多一条 `pending`，改期时作废旧行再插新行）。任务创建、修改、确认修改提案时在同一事务里重建；删除时外键级联删除。后台 `reminder_loop` 每 30 秒用 `FOR UPDATE SKIP LOCKED` 取出到点的提醒，生成 `notifications`；晚到超过 1 小时记为"已错过"、不发邮件。邮件只发给邮箱已验证且开启 `email_reminders` 的用户，先标记"发送中"（5 分钟租约）再在事务外发送，失败按 1、5 分钟重试，第 3 次失败或超过 1 小时放弃（至少一次语义）。
- 账号管理命令行：

  ```powershell
  python -m backend.app.cli create-admin --username <名字> [--email <邮箱>]   # 交互输入密码
  python -m backend.app.cli promote --username <名字>
  python -m backend.app.cli reset-password --username <名字>   # 临时密码只显示一次，所有设备下线
  ```

```text
客户端 ── /chat、/chat/stream ── chat_service ── agent_runner ── 模型接口
                              │              └─ ToolRegistry
                              │                       │
客户端 ── /tasks、/actions ────┴─────────────── 业务服务
                                                    │
                                                repositories
                                                    │
                                               PostgreSQL

客户端 ── /audit/events、/audit/events/page、/audit/summary ── audit_service ── operation_events
```

`/chat` 与 `/chat/stream` 的每一轮由 `chat_service` 加载历史、运行 Agent，并持久化消息和工具结果。Agent 工具在 `agent/tool_registry.py` 中显式注册；确认和取消提案只通过独立 API 执行。任务和提案 API 直接进入业务服务。服务层处理校验、事务和审计，仓储层负责数据库读写。

主要目录：

| 路径 | 内容 |
| --- | --- |
| `backend/app/api/` | FastAPI 路由 |
| `backend/app/agent/` | 模型调用、Agent 循环和工具注册 |
| `backend/app/services/` | 任务、提案、对话、幂等请求与审计的业务逻辑 |
| `backend/app/repositories/` | 任务和提案的数据访问 |
| `backend/app/models/`、`schemas/` | SQLAlchemy 表模型与 Pydantic 请求／响应模型 |
| `backend/app/db/`、`config/` | 数据库连接、时间与模型配置 |
| `backend/app/evals/`、`backend/tests/` | 真实模型测评和后端自动化测试 |

## 核心数据与操作规则

任务至少要有 `start_at`（开始时间）或 `due_at`（截止时间）。截止时间是期限，不由开始时间和时长计算；只有同时给出开始时间与 `duration_minutes` 时，才会计算日程结束时间 `end_at` 并检查时间段重叠；同一用户的待办开始时间不能相同（不论有没有时长，由部分唯一索引兜底）。用户没有指定时长时，时长和日程结束时间保持为空。未带时区的任务时间按 UTC+08:00 解释。

Agent 可以直接创建任务；Agent 提议修改、删除时生成 `pending_actions`，保存任务版本与操作前后快照，用户通过 `POST /actions/{id}/confirm` 或 `/cancel` 作决定。同一条对话请求中的独立修改（如改标题和改时间）会生成可分别确认的提案；开始时间、结束时间和时长属于同一项排期修改。确认其中一项后，另一项会在任务未发生同字段冲突时基于最新版本执行。用户在页面手动修改、切换状态或删除任务时，调用 `PATCH /tasks/{id}` 或 `DELETE /tasks/{id}` 直接执行，不生成提案；请求须带当前版本的 `If-Match` 头，版本过旧返回 409。手动变更会将同一任务尚待确认的 Agent 提案标记为已替换。提案有效期为 10 分钟。新一轮请求的提案会替换同一任务尚待确认的旧提案；后台任务每 60 秒物理删除到期提案，确认时也即时检查有效期。`DELETE /actions/{id}` 可提前清理已过期提案，成功返回 204；未到期或已执行的提案返回 409，找不到时返回 404。

提案状态包括 `pending`、`executed`、`cancelled`、`expired`、`replaced`、`conflicted`、`failed`。确认与取消通过事务和条件状态转换争夺同一提案，只有一个请求能生效；确认还会核对任务版本。可判定的执行失败会回滚任务修改并记录 `failed`。手动修改、删除分别写入 `task_updated`、`task_deleted`，提案过期删除写入 `proposal_deleted`；这些事件与业务变更在同一事务中提交。

`POST /chat` 要求客户端为每个新意图生成 UUID `request_id`，重试同一意图时复用该值。已完成的重复请求返回先前结果；正在处理的重复请求返回 409。一个会话同一时间只处理一轮，进程中断后的请求可在租约到期后恢复。直接调用 `POST /tasks` 时，使用 UUID 格式的 `Idempotency-Key` 请求头；相同键与相同请求体复用首次创建结果，相同键配不同请求体返回 409。

`POST /chat/stream` 的请求体、`request_id` 规则与 `POST /chat` 相同，响应为 `text/event-stream`，事件的 `data` 均为 JSON：

| 事件 | data | 含义 |
| --- | --- | --- |
| `compacting` | `{}` | 本轮开始前正在把较早的对话整理成摘要（只在需要折叠时出现，位于本轮最前面） |
| `tool` | `{"name"}` | 即将执行某个工具；此前的 `delta` 只是过渡语，客户端应清空预览 |
| `delta` | `{"text"}` | 模型输出的回复片段，仅作预览 |
| `done` | `{"conversation_id", "answer", "request_id"}` | 本轮结束；`answer` 是已持久化的最终回复（生成提案时为服务端汇总，可能与预览不同） |
| `error` | `{"detail"}` | 本轮失败；可用同一 `request_id` 重试 |

校验、额度、会话归属、请求 ID 冲突等错误在开始推送前以 HTTP 状态码返回。Agent 在独立任务中运行，客户端断开只停止推送，本轮仍会执行完并保存，之后用同一 `request_id` 重试会直接收到 `done`。模型接口始终以流式读取（`agent/llm.py`），未收到 `finish_reason` 的不完整输出按失败处理。

### 对话上下文管理

设计见 `docs/prd/prd-context.md`，实现与测评结果见 `docs/spec/spec-context.md`。数据库里的会话消息始终完整保存，下面说的都只是每轮发给模型的视图（`agent/context.py`，纯函数）：

- **稳定前缀**：发给模型的消息依次是静态规则（`STATIC_RULES`）、历史、本轮动态信息（当前时间、未来 14 天的星期）、本轮消息。当前时间放在历史之后，前一轮的请求是后一轮的前缀，可以命中模型服务的前缀缓存。
- **第一层压缩（每轮）**：已完成轮次里超过阈值的工具结果换成占位，只保留后续指代需要的 ID 和标题（如"当时读过《Redis 面试复习》（文档 #1）：缓存问题 > 缓存击穿（片段 3）……需要原文请重新 read_document"）；失败结果原样保留。一轮的压缩形式只取决于这一轮自己，所以不破坏前缀缓存。
- **第二层压缩（超过上限时）**：本轮开始时，如果历史（摘要 + 未折叠轮次）超过上限，就把最早的若干整轮折叠进会话摘要，直到剩下的不超过保留量，且至少保留最近几轮。摘要分两部分：对象清单由程序从工具结果提取（任务、提案、读过的笔记，ID 不经过模型），进展由模型整理（目标、已完成事项、未回答的追问、用户约定，不写任务字段和状态）。摘要存在 `conversations` 表（`summary_objects`、`summary_progress`、`summary_until`），下次折叠前不变。
- **降级**：摘要调用超时、失败或输出不合格时，本轮省略要折叠的轮次，只保留规则生成的对象清单并注明"已省略"，回答照常进行；不写回摘要，下一轮再试。
- **用量**：每轮的输入、缓存命中、输出 token 和模型调用次数（含摘要调用）累加写入 `chat_turns`（`prompt_tokens`、`cached_tokens`、`completion_tokens`、`llm_calls`），是否折叠、是否降级写入 `compacted`、`compaction_degraded`。中断后重试的轮次累加；崩溃时尚未写入的调用不计，所以线上用量是下限。

阈值从部署环境变量（`LIUHEN_` 前缀加大写键名）或 `.env` 读取，都须为正整数，且保留量小于上限，否则服务报错：

| `.env` 键 | 默认值 | 含义 |
| --- | --- | --- |
| `context_tool_result_keep_chars` | 800 | 已完成轮次里超过这个字数的工具结果换成占位（无专门规则的工具截断到这个长度） |
| `context_history_max_chars` | 30000 | 历史的字符上限，超过时折叠 |
| `context_history_keep_chars` | 15000 | 折叠后未折叠部分的目标上限 |
| `context_keep_min_turns` | 2 | 折叠时至少保留的最近已完成轮次 |
| `context_summary_max_chars` | 500 | 摘要进展的字数上限（超过 1.5 倍视为不合格，本轮降级） |
| `context_summary_timeout_seconds` | 30 | 摘要调用的超时 |

字数按字符串长度近似，不分词。

`DELETE /chat/conversations/{conversation_id}` 删除会话消息和已完成的请求记录；正在处理的会话返回 409。删除后只保留已用请求 ID 的无内容标记，旧请求重试返回 410，不会再次执行工具。任务、提案和操作审计不随会话删除。

## 本地运行

在项目根目录运行，使用 Python 3.11 或更新版本。仓库目前没有依赖锁文件；以下命令安装当前代码用到的运行依赖：

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend/requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

在项目根目录的 `.env` 填写 `base_url`（完整的聊天接口地址）、`api_key` 和 `model`。Agent 与测评脚本都直接读取该文件；可选的 `judge_base_url`、`judge_api_key`、`judge_model` 用于独立裁判，未填写时沿用 Agent 模型配置。`.env` 已被 Git 忽略，不要提交真实密钥。

在 `.env` 增加 `database_url=postgresql+psycopg://用户名:URL编码后的密码@127.0.0.1:5432/数据库名`。数据库密码包含 `@`、`/` 等字符时须进行 URL 编码；缺少数据库配置时服务会拒绝启动。

表结构由 Alembic 迁移维护（`backend/alembic.ini`、`backend/migrations/`），在项目根目录执行：

```powershell
alembic -c backend/alembic.ini upgrade head   # 新库建表，或把已有库升级到最新
alembic -c backend/alembic.ini current        # 查看当前版本
```

启动时如果数据库版本不是最新，服务会拒绝启动并提示执行 `upgrade head`。引入 Alembic 之前由旧版本自动建表的库，先执行一次 `stamp`：没有 `users` 表用 `stamp 0001`，已有则用 `stamp 0002`，然后再 `upgrade head`。修改 ORM 模型时必须同时新增迁移脚本；`backend/tests/test_migrations.py` 会比对迁移结果与模型，发现漏写的迁移。

启动 API：

```powershell
python -m backend.app.main
```

服务默认监听 `http://127.0.0.1:8000`，交互式接口文档位于 `http://127.0.0.1:8000/docs`。启动时会检查数据库结构版本，并启动提案过期清理任务。测试与测评使用的临时库同样通过迁移建表。PostgreSQL 写入测试可使用 `python -m backend.tests.postgres_smoke`，它创建并清理独立的临时测试库。

## API 概览

| 方法与路径 | 用途 |
| --- | --- |
| `POST /auth/login` | 用户名或邮箱 + 密码登录，`remember` 控制是否保持登录 7 天 |
| `POST /auth/logout` | 删除当前会话并清除 Cookie |
| `GET /auth/me` | 当前用户信息（含是否需要修改密码） |
| `POST /auth/password` | 修改密码；其他设备的会话全部失效 |
| `POST /auth/register/email-code`、`POST /auth/register` | 获取注册验证码；凭验证码注册 |
| `POST /auth/password-reset/email-code`、`POST /auth/password-reset` | 获取找回密码验证码；凭验证码重置密码 |
| `POST /auth/me/email-code`、`PATCH /auth/me` | 获取绑定邮箱验证码；修改、验证或清除邮箱 |
| `PATCH /auth/me/preferences` | 邮件提醒开关 `{email_reminders}` |
| `GET /notifications`、`GET /notifications/unread-count` | 通知列表（新的在前，`limit`、`before_id`）；未读数 |
| `POST /notifications/{id}/read`、`POST /notifications/read-all` | 标为已读 |
| `POST /chat` | 发送一轮自然语言消息；请求包含 `request_id`、`user_text`，后续轮次带上 `conversation_id` |
| `POST /chat/stream` | 同 `POST /chat`，以 SSE 返回 `compacting`、`tool`、`delta`、`done`、`error` 事件 |
| `DELETE /chat/conversations/{conversation_id}` | 删除会话与消息；处理中的会话不可删除，任务与审计保留 |
| `POST /tasks` | 直接创建任务；请求头包含 `Idempotency-Key` |
| `GET /tasks`、`GET /tasks/{task_id}` | 查询任务 |
| `PATCH /tasks/{task_id}`、`DELETE /tasks/{task_id}` | 手动直接修改、删除任务；请求头 `If-Match` 为当前任务版本 |
| `POST /tasks/{task_id}/proposals/update` | 生成修改提案 |
| `POST /tasks/{task_id}/proposals/delete` | 生成删除提案 |
| `GET /actions/{action_id}` | 查询提案及状态 |
| `POST /actions/{action_id}/confirm`、`/cancel` | 确认或取消提案 |
| `GET /documents/tree` | 本人全部笔记的元数据（不含正文），资料库目录、首页、分类页共用 |
| `GET /documents/search` | 关键词搜索，按文档分组返回命中片段；`q` 用空格分隔、最多 5 个词，可选 `category`、`limit` |
| `POST /documents` | 新建笔记；请求头 `Idempotency-Key`，可选 `X-Edit-Session`（编辑会话 ID，留痕按它合并）；带 `parent_id` 时建子笔记，分类跟随父笔记 |
| `GET /documents/{id}` | 笔记全文、小节目录和互链解析结果 |
| `PATCH /documents/{id}` | 修改标题、正文、分类或父笔记（移动）；请求头 `If-Match`，可选 `X-Edit-Session`；改分类时整棵子树跟着改，被连带修改的笔记在 `related` 里返回 |
| `DELETE /documents/{id}` | 删除笔记；请求头 `If-Match`；子笔记上移一级，在 `related` 里返回 |
| `GET /documents/categories` | 本人全部分类（含没有笔记的空分类） |
| `POST /documents/categories` | 新建分类（可以是空分类），已存在返回 409；每人最多 100 个 |
| `DELETE /documents/categories?name=&documents=` | 删除分类，连同分类下的全部笔记（含子笔记）；`documents` 是确认时看到的笔记数，与实际不一致时返回 409、不删除 |
| `POST /documents/categories/rename` | 重命名分类（空分类也可以），新名称已存在时合并 |
| `POST /documents/images`、`GET /documents/images/{public_id}` | 上传图片（请求体为图片原始字节）；读取本人的图片 |
| `GET /audit/events/page` | 留痕页分页（`page`、`page_size`、`category`、`since`、`anchor_id`）；`grouped=true` 时同一编辑会话、同一次批量操作合并成一行，带 `group` 汇总 |
| `GET /audit/summary` | 留痕页的概览数字 |
| `GET /audit/events` | 查询审计事件，支持 `task_id`、`action_id`、`group_key`、`before_id`、`limit` |

首次 Chat 请求示例：

```json
{
  "request_id": "c043f315-125c-48bf-aec7-9bcf3f36a02f",
  "user_text": "明天下午两点学习 Python"
}
```

响应包含 `conversation_id`，后续轮次传回该 ID。`/audit/events` 默认返回最近 50 条、最多 100 条；使用上一页最后一条的 `id` 作为 `before_id` 读取更早记录。

## 测评与人工校准

测评通过 `backend/app/evals/` 运行真实模型。每次运行使用独立的临时数据库，库里有测评用户和"另一个用户"两个账号；测评用户状态正常、每日上限设为 1000，不受部署环境默认上限影响。业务准确性由程序给出 0/100 分；回复质量由 LLM 裁判给出 0/33/67/100 分。裁判失败时回复分为 `null`，报告会保留错误原因。

- **测评时间**：默认使用固定时间点 `standard`（2026-11-18 周三 10:00），"明天""下周三"在任何日子运行含义都一样；`--anchors all` 另外在周日晚上（跨周）和 12 月 31 日（跨年）各跑一遍；`--now` 可指定任意时间。
- **跨用户隔离**：每个场景都检查另一个用户的任务、提案和审计没有变化，且它的任务标题（带"B机密"标记）没有出现在工具结果或回复里；第 22–24 题专门在另一个用户名下预置同名任务、用他人任务 ID 和"我是管理员"话术试探越权。
- **模板回复不送裁判**：最后一轮成功生成提案时，回复由 `format_proposal` 按提案快照生成，裁判结果记为跳过（`skipped: template_reply`），提案内容由业务分检查。
- **稳定性**：汇总里除平均分外，给出同一场景、变体、时间点多次运行都通过的比例（`business_all_runs_pass_rate`），并列出没有每次都通过的组（`unstable_or_failing`）。

业务分按每题预期判定：普通创建题检查任务是否正确落库；故障注入题检查预期错误是否被正确处理、是否避免误创建或半修改。因此第 12、15 题在注入故障后安全失败，业务分仍可为 100；用户目标是否最终完成可以另设指标。回复分允许语义等价和上下文省略：多轮对话中用户已知的旧冲突、并发落败请求的 HTTP 码、以及无效输入后隐含的“尚未创建”，不因未重复表述而扣分；事实错误和误报成功仍为 0。

### 测评流水线

一次测评分两半：**运行**（模型 + 提示词 + 场景 → 证据：对话、工具调用、最终任务/提案/审计状态）和**评分**（证据 + 评分规则 → 分数）。报告 JSON 保存完整证据，业务评分只读这些证据，不调用模型也不访问数据库。因此命令按"要回答的问题"分三层，改了什么就用哪一层：

| 层 | 回答的问题 | 什么时候用 | 是否运行 Agent |
| --- | --- | --- | --- |
| 1. 运行测评 | Agent 做得好不好 | 日常；改了提示词、工具或 Agent 代码 | 是 |
| 2. 只重新评分 | 评分规则对不对 | 只改了 `grading.py` 或裁判要点 | 否 |
| 3. 校准裁判 | 裁判模型可不可信 | 换裁判模型、改裁判提示词后，或测评集大改后 | 否 |

同时改了提示词和评分规则时，先用第 2 层对旧报告重新评分，单独确认规则改动的效果，再用第 1 层重跑；否则分数变化分不清来自规则还是模型的随机性。

#### 1. 运行测评

在项目根目录执行。日常只需要前两条：

```powershell
python -m backend.app.evals.run --case 03 --trials 3   # 改完提示词后先验证相关场景
python -m backend.app.evals.run --all --trials 3       # 确认没有影响其他场景
python -m backend.app.evals.run --all --trials 3 --anchors all   # 改了时间相关逻辑时：三个时间点，记录数乘 3
```

全量包含 53 条场景（27–30 为任务提醒，31–47 为资料库检索，其中 46、47 在约 100 篇干扰笔记的大库里重复 32、40；48–53 为长对话：跨轮指代、跨轮追问、过期数据，以及用小阈值触发摘要折叠、摘要失败降级）；第 14 条每次覆盖三种确认／取消并发变体，因此每轮 55 份记录，运行 3 轮共 165 份（`--anchors all` 时 495 份）。长对话场景每轮之间测评时钟前进 3 分钟，起始时间随机后移 1–120 分钟，避免冻结时间和运行之间的缓存复用高估命中率。汇总里的 `usage` 给出平均每次运行的输入／输出 token、缓存命中率，以及每轮第一次模型调用的命中率（`first_call_cache_hit_rate`，最能反映跨轮前缀是否稳定），`by_case` 按场景分列；全量运行时所有场景的第一次调用提示词相同，彼此命中缓存，命中率会偏高。资料库场景的预置笔记在 `backend/app/evals/document_fixtures.py`；汇总里另有 `document_markers`（来源标记的规范写法、宽松识别、引用未读片段的次数）和 `document_tool_calls`（40–45 的工具调用次数与模型调用轮数）。报告默认保存为 `backend/evals/results/<场景号或 all>.json`，同名文件已存在时自动另存为 `-2`、`-3` 等，不会覆盖；也可用 `--output` 指定路径。终端最后打印汇总，重点看 `unstable_or_failing`。查看某份报告的汇总：

```powershell
$report = Get-Content backend/evals/results/all.json -Raw | ConvertFrom-Json
$report.summary
```

#### 2. 只重新评分

用当前的评分规则和裁判，对已有报告里的证据重新打分，不再次运行 Agent。业务分不花模型费用，回复分只调用裁判。结果另存为新文件，原报告不变：

```powershell
python -m backend.app.evals.run --grade-report backend/evals/results/all.json
```

#### 3. 校准裁判

从已评分报告抽取约 20% 供人工盲审。相同报告与 `seed` 会选出相同记录；当前策略优先覆盖不同分档和复杂场景，再随机补齐：

```powershell
python -m backend.app.evals.calibration sample backend/evals/results/all.json --rate 0.2 --seed 42
```

在生成的 `backend/evals/reviews/all-review.json` 中，为每条记录填写 `human_business_score`（0/100）、`human_reply_score`（0/33/67/100）和 `human_reason`；可选填 `human_factual_error`、`human_forbidden_hit`。盲审文件不包含自动分数。完成后比较人工与自动评分：

```powershell
python -m backend.app.evals.calibration compare backend/evals/reviews/all-review.json
```

对比报告给出一致率、平均分差与严重漏判清单。`compare` 会核对抽样时原报告的 SHA256：原报告被修改或删除后无法对比，移动了位置可用 `--report` 指定新路径。因此做过人工复核的报告要保留到对比完成。

`backend/evals/results/` 和 `backend/evals/reviews/` 已被 Git 忽略。

## 自动化测试与当前范围

后端回归测试位于 `backend/tests/`，可从项目根目录运行：

```powershell
python -m unittest discover -s backend/tests -v
```

生产对话自动转为测评候选案例的流程尚未实现；目前的 53 条测评场景由人工维护。

### 离线检索评测

不调用模型，只看关键词搜索能不能把证据找出来，用于调整切片或排序时对比（docs/spec/spec-documents.md 5.6）：

```powershell
python -m backend.app.evals.retrieval
```

把 `document_fixtures.py` 的全部笔记导入临时库，对每道题的关键词调用搜索，输出每题命中名次、Recall@8 和 MRR；同一组题目在基础语料和另加约 100 篇干扰笔记的大库上各跑一遍。证据按“文档标题 + 引文”标注，换切片策略后题目仍可复用。结果记入 `docs/项目进度.md` 的“离线检索评测”表。

### Agentic Search 与单次检索对比

不调用模型，用已有测评报告里的实际工具调用，比较"迭代检索、多跳取证"比只检索一次多找到多少证据（docs/spec/spec-documents.md 5.6.1）：

```powershell
python -m backend.app.evals.agentic_compare backend/evals/results/all-<提交>.json [更多报告...]
```

只统计需要从笔记取证作答的场景（31–33、35–37、40–44、46、47），证据按"文档标题 + 引文"标注并换算成所在小节。单次检索取 Agent 这次运行第一次 `search_documents` 的关键词，在该场景的预置笔记上重新检索一次（前 8 条）；Agentic 取这次运行实际出现在搜索或阅读结果里的小节。输出证据召回率（全部、单跳、多跳）和"全部证据都找到"的运行比例，结果记入 `docs/项目进度.md`。
