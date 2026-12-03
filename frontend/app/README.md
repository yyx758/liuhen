# 留痕前端

以 `../reference/index.html` 为主要视觉原型，并参考新增的“留痕”页面设计，使用 Vue 3、TypeScript、Vite 和 Vue Router 实现首页、对话、日历、待办、资料库和留痕页面。沿用原型 CSS，并按原型结构还原页面和待办弹窗。资料库接入 `/documents` 接口（见下文“资料库”）。当前共享状态较少，使用 `src/state.ts` 的 Vue 响应式对象，没有引入 Pinia。

## 本地运行

先在仓库根目录启动 FastAPI：

```powershell
python -m backend.app.main
```

另开终端：

```powershell
cd frontend/app
npm ci
npm run dev
```

访问 `http://127.0.0.1:5173/`。开发服务固定监听 IPv4 地址 `127.0.0.1` 和端口 `5173`；修改 Vite 配置后需停止旧进程并重新运行 `npm run dev`。Vite 在开发环境将 `/auth`、`/admin`、`/tasks`、`/chat`、`/actions`、`/audit`、`/notifications`、`/documents` 代理到 `http://127.0.0.1:8000`。部署时可设置 `VITE_API_BASE_URL` 指向同源反向代理的 API 地址；笔记里的图片靠 Cookie 鉴权，API 必须与页面同源。

在 Windows 上重新执行 `npm ci` 前，先停止正在运行的本项目前端开发服务器；Vite 加载的原生模块可能使依赖清理遇到 `EPERM`。日常启动无需重复执行 `npm ci`。

## 当前交互

- 登录：除 `/login` 外的页面都需要登录，未登录时跳到 `/login?redirect=原地址`。登录态在 HttpOnly Cookie 中，前端代码不读写令牌；启动时调用 `GET /auth/me` 确认当前用户（`src/auth.ts`）。任意接口返回 401 时清空本地数据并回到登录页。注册入口提示"即将开放"，忘记密码提示联系管理员。
- `/account/password` 修改密码；管理员重置密码后，改密前只能停留在这个页面。右上角头像菜单提供修改密码和退出登录。
- 本地对话列表按用户分别保存在 `localStorage` 的 `liuhen.chats.<用户 ID>`，登出或切换账号时清空内存中的数据。
- 开发代理：`/auth`、`/tasks` 等接口前缀与前端路由重名，浏览器直接打开页面（请求 HTML）时由前端处理，`fetch` 请求才转发到后端（`vite.config.ts`）。
- 首页和对话把自然语言发送到 `POST /chat/stream`（`api.chatStream`）。每轮生成 `request_id`；发送失败后重试会复用同一个 ID。
- 对话页将助手回复按 Markdown 渲染（段落、列表、强调、链接、代码块等）；解析时禁用原始 HTML，再清理生成的 HTML 后显示。用户消息仍按原文展示。
- 手动创建使用 `POST /tasks` 和 `Idempotency-Key`。同一表单内容重试沿用同一个键。
- 页面上的手动编辑、完成状态切换和删除直接调用任务接口，并带当前版本 `If-Match`；Agent 对话产生的修改、删除建议须由用户在对话或留痕页确认。
- 提案到期后立即从留痕页的“需要确认”筛选和对话建议中隐藏，导航计数同步更新；后端定时删除到期提案并保留审计事件。
- 启动刷新只读取任务、当前待确认提案和最近 3 条审计记录。对话页按当前会话读取相关提案，任务的 AI 来源由任务列表接口给出，不再为了这些信息下载全量审计记录。对话列表和消息展示保存在当前浏览器，会话消息也持久化在后端。侧栏删除会话会清理两处记录；后端尚无供前端读取会话列表和历史的 HTTP 接口，因此清除浏览器存储后无法恢复列表。
- 留痕页通过 `/audit/events/page?page=页码&page_size=20` 按页查询，可使用上一页、下一页、页码按钮和指定页跳转；响应提供当前页、总条数、总页数和记录 ID 上界 `anchor_id`。后续页沿用该上界，翻页期间新增记录不会挤动当前结果。失败、已取消和本周筛选在后端执行，概览数字来自 `/audit/summary`。“需要确认”从有效提案列表读取并在前端分页。笔记的事件按 `grouped=true` 合并：同一编辑会话的多次保存、一次移动或重命名分类改到的多篇笔记各显示为一行（保存次数、起止时间、改了什么），点“展开”用 `/audit/events?group_key=` 读取逐条记录。展开“轨迹”时仍按需使用游标接口 `/audit/events` 读取相关审计记录；后端没有保存完整工具调用步骤，因此不显示原型中的示例步骤或平均步数。
- 流式回复：`EventSource` 只支持 GET，因此用 `fetch` 读取响应体并按空行切分 SSE 事件。`delta` 追加到预览，`tool` 清空预览并显示工具状态（如“正在创建任务…”），`done` 用已保存的回复替换预览；收到 `error` 或连接中断时标记发送失败，可用原请求重试。预览与正式回复使用同一套 Markdown 渲染与清理。
- 原型中的任务分类、备注和子任务还没有对应的后端字段；相关位置保留原型布局，但不会把未保存的数据显示为操作成功。任务列表与日历显示真实后端数据，因此数量和原型示例不同。

## 资料库

- 布局：`/library` 下的页面共用全宽工作区 `views/library/LibraryLayout.vue`。左侧目录按分类 → 笔记 → 子笔记排列（最多 5 层），右侧是首页（按分类分组）、分类页、搜索页（`/library/search?q=`）或文档页。目录数据来自 `GET /documents/tree`，存在 `library.ts`；新建、移动、删除、重命名分类后用接口返回的 `related` 就地更新，不重新拉取。目录"…"菜单和右键菜单的操作在 `libraryActions.ts`。
- 文档页 `views/DocumentPage.vue`：先阅读后编辑，同一页切换。阅读态的渲染见 `documentMarkdown.ts`：小节标题按后端切片的同一规则识别（大纲与定位依赖它）；只加载本站图片，外链图片显示为链接；`[[互链]]` 与 `.md` 相对链接按后端解析结果站内跳转；代码块高亮见 `editor/highlight.ts`。查询参数 `h`（小节路径）、`q`（引文）由 `documentLocate.ts` 定位并高亮，定位不到时依次退到小节、文档开头并提示。
- 编辑器：基于 Milkdown 的所见即所得编辑，正文仍存 Markdown；代码在 `src/editor/`，第一次进入编辑态时才加载。`markdown.ts` 是编辑器与 Markdown 之间的转换规则（互链、front matter、紧凑列表、表格不补齐），`plugins.ts` 处理输入触发、粘贴和图片上传，`views.ts` 是图片、原始 HTML、互链的节点视图；工具栏、插入菜单、浮层在 `components/editor/`。
- 自动保存 `useAutosave.ts`：停止输入 1.5 s 后保存，持续输入时最多等 10 s。同一次编辑的保存都带同一个 `X-Edit-Session`，留痕页按它合并成一行。版本冲突（409）、笔记已删除（404）、内容不合法（422）、断网分别提示；离开时还有未保存的修改会弹出确认。新建页 `/library/new?category=&parent=&title=` 进入即为编辑态，第一次保存后地址换成 `/library/:id`。
- 导入 `documentImport.ts`：选一个 UTF-8 的 `.md` 文件，可同时选它引用的图片；按文件名匹配 `![…](相对路径)` 和 `![[图.png]]`（跳过代码块），上传后改写为本站地址，直接创建笔记并进入编辑态，没匹配上的图片在顶部列出。
- 对话页：回复下方显示服务端生成的来源卡片（`components/SourceCards.vue`），点击进入文档页定位；回复预览中隐藏来源标记。
- 手动试用清单见 `docs/prd/prd-library-editor.md` 第 11 节和 `docs/spec/spec-documents.md` 4.14，示例笔记在 `docs/spec/samples/`。

运行 `npm run build` 进行 TypeScript 检查和生产构建；`npm run test` 运行单元测试（编辑器的 Markdown 往返测试，样例在 `src/editor/__samples__/`，改动转换规则后要跑）。
