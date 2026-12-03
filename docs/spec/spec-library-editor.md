# spec：资料库编辑体验改版

对应 PRD：`docs/prd/prd-library-editor.md`（v0.2）。本文写"怎么实现"；决策编号 D1–D20、问题编号 Q1–Q8 指这份 PRD。"文档 PRD Dn""文档 spec x.y"分别指 `prd-documents.md`、`spec-documents.md`。交互以原型 `frontend/reference/library-editor.html` 为准，原型代码不复用（PRD D20）。

## 0. 分部与顺序

| 部分 | 内容 | 状态 |
| --- | --- | --- |
| 0 | 编辑器内核验证：Tiptap 与 Milkdown 各做一次小验证，选定后补写第 3 部分 | 已完成：选定 Milkdown（0.3）；中文输入法待作者手动确认（0.4） |
| 1 | 后端：父笔记字段与规则、目录接口、分类重命名、审计分组键、迁移 `0010` | 已完成（后端测试 438 个通过，PostgreSQL 冒烟通过） |
| 2 | 前端框架：资料库全宽布局、路由、目录数据、左侧目录、首页、分类页、搜索页、文档页阅读态、"移动到…" | 已完成（`npm run build` 通过，浏览器走查见 2.10） |
| 3 | 编辑器与自动保存：编辑态、输入方式、粘贴、原文块、Markdown 往返测试、保存状态与冲突 | 已完成（往返测试 34 个通过，`npm run build` 通过，浏览器走查见 3.9；中文输入法作者已手动确认） |
| 4 | 留痕页合并显示、清理旧代码与旧接口、文档更新、作者试用 | 开发已完成（后端测试 435 个、PostgreSQL 冒烟、`npm run test`、`npm run build` 通过，浏览器走查见 4.5）；作者试用中，按反馈补了新建分类、移到新分类、补上本地图片（4.6） |

第 0 部分和第 1 部分互不依赖，可以先后或交替做；第 2 部分依赖第 1 部分的接口；第 3 部分依赖第 0 部分的结论和第 2 部分的页面。每一部分完成、测试通过后提交，再开始下一部分。第 3 部分的编辑器细节等第 0 部分有结论后补写，本文先写与内核无关的部分（3.1、3.2、3.3）。

---

## 第 0 部分：编辑器内核验证

### 0.1 候选与做法

- 候选：Tiptap（ProseMirror 封装，Vue 3 组件 + Markdown 扩展）、Milkdown（ProseMirror + remark，以 Markdown 为中心）。验证时以 npm 上的当前版本为准，记下版本号和发布日期。
- 依赖用 `npm install --no-save` 临时安装，不改 `package.json` 和锁文件。注意：再执行一次 `--no-save` 安装时，npm 会把上一次临时装的包当作多余的删掉，所以要一次装齐。
- 在 `frontend/app` 里临时加一个只在开发环境可见的验证页，两个内核各接一遍。验证代码**不提交**，只把结论写进 0.3；安装的依赖在选定后只保留选中的那个。
- 样例集：`docs/spec/samples/*.md`（含 front matter、`===` 式标题）、原型 `library-editor.js` 里的 8 篇示例笔记、作者挑的 3 篇真实笔记，再补一篇"边界写法"笔记：原始 HTML、脚注、任务列表、数学公式、引用里的列表、表格列对齐、带语言的代码块、`[[标题#小节|文字]]`、`[文字](其他笔记.md#小节)`、`![说明](/documents/images/<id>)`、行内图片。

### 0.2 验收项

每项记"通过 / 不通过 / 需要自己实现（工作量估计）"：

| 项 | 检查 |
| --- | --- |
| 往返 | 样例逐篇"Markdown → 编辑器 → Markdown"，用现有 `renderDocument` 渲染原文和输出，HTML 一致（PRD D4）。不一致的列出写法 |
| 原文块 | 编辑器不认识的块能否作为"可编辑的纯文本块"保留并原样写回（PRD D3）；front matter 能否放在开头单独显示 |
| 自定义节点 | 互链（不可拆开的整体，带目标标题、小节、显示文字三个属性）、带说明的图片（说明即 alt）、`.md` 相对链接保留原写法 |
| 输入规则 | 块级：段首 `#`～`###`、`-`、`*`、`1.`、`>` 加空格；`` ``` `` / `---` 后回车。行内：`**`、`*`、`~~`、`` ` ``、`[[…]]`。都能撤销 |
| 中文输入法 | 微软拼音组字过程中不触发转换、不丢字；`、` 能打开 `/` 菜单，`【【` 能打开互链选择，`》` 加空格转引用 |
| 粘贴 | 有没有可以拦截粘贴、自己把 HTML 或 Markdown 转成文档内容的入口（PRD D6） |
| 菜单与浮层 | `/` 菜单、选区浮动工具栏、块手柄是否有现成扩展，或自己实现的难度 |
| 工程 | `vue-tsc` 与 `vite build` 通过；打包后增加的体积（gzip）；许可证；最近一年是否持续发布 |

### 0.3 结论（2026-12-03）

**选定 Milkdown**（`@milkdown/kit` 7.23.1）。样例集共 31 篇：spec 示例 2 篇、原型示例 8 篇、边界写法 21 篇（作者的真实笔记还没有加入，第 3 部分写往返测试时补）。往返判断按 0.2：用现有 `renderDocument` 比较原文和输出的渲染结果。

| 项 | Tiptap 3.35.1（`@tiptap/markdown`，基于 marked） | Milkdown 7.23.1（基于 remark） |
| --- | --- | --- |
| 往返，默认配置（前 28 篇） | 渲染一致 17/28，二次往返稳定 23/28。**会丢内容**：原始 HTML 只剩文字；front matter、任务列表的方框丢失；空列表项"1. 2."整段消失；嵌套列表每往返一次都变 | 渲染一致 19/28，稳定 28/28。原始 HTML、任务列表、脚注原样保留 |
| 往返，Milkdown 定制后（31 篇） | 未做：丢内容的几处要逐个写 marked 扩展补 | 渲染一致 30/31，稳定 31/31（例外见下） |
| 输入规则（浏览器实测） | 两者都基于 ProseMirror，机制相同 | `## `、`1. `、`> ` 块级转换；`**粗**`、`` `码` ``、`~~删~~` 行内转换；`【【锁】】` 转互链；回车两次退出列表和引用；`Ctrl+Z` 撤销 |
| 自定义节点 | 可行（扩展里定义 Markdown 解析和输出） | 已验证：互链节点（含输入规则）、front matter 块 |
| 粘贴（浏览器实测） | — | Markdown 文本自动解析；网页 HTML 只保留文档结构里有的格式（样式去掉，`font-weight` 识别为加粗、链接保留）；外链图片会被保留，需要自己过滤 |
| 界面插件 | BubbleMenu、Suggestion 等现成 | kit 自带无界面的斜杠菜单、浮层、块手柄、上传、剪贴板插件，界面自己做 |
| 表格操作（浏览器实测，2026-12-03 作者提出） | — | kit 的 `tableBlock` 组件：悬停行间或底边出现横线和"+"加行、悬停列间出现竖线和"+"加列，行首、列首手柄选中整行整列后删除、对齐，拖动手柄排序；只需提供按钮图标和样式 |
| 体积（gzip，单独打包） | 177 KB（只含基础功能） | 164 KB（含斜杠菜单、浮层、块手柄插件）；再加上表格组件和 CodeMirror 代码块为 256 KB，100 多个语言包按需加载、不计入 |
| 许可证、维护 | MIT，2026-11-27 有新版本 | MIT，2026-11-28 有新版本 |
| 中文输入法 | 两者组字处理都来自 ProseMirror | 待作者在验证页手动确认（0.4） |

理由：PRD D3、D4 把"不丢内容"放在第一位。Tiptap 默认就会丢原始 HTML、front matter、空列表项，要逐个补解析扩展；Milkdown 以 Markdown 语法树为中心，默认就能保留这些写法，多次往返完全稳定，剩下的差异都能靠配置或小插件解决。

**Milkdown 定制项**（第 3 部分按此实现，验证代码见本地 `frontend/app/spike/milkdown-custom.ts`）：

1. 列表符号用 `-`：`remarkStringifyOptionsCtx` 设 `bullet: '-'`。
2. 去掉 `remarkPreserveEmptyLinePlugin`：否则空段落会写成 `<br />`，现有渲染器（禁用原始 HTML）把它显示成文字。代价：编辑时留的空段落保存后不保留（Markdown 本身表达不了），重新打开时消失。
3. front matter：`remark-frontmatter`（5.0.0，MIT）加自定义的 `frontmatter` 块节点，只能改文字，原样写回。
4. 互链：
   - 解析与输出：自定义 remark 插件把文字里的 `[[…]]`、`![[…]]` 识别为 `wikiLink` 节点，并给 remark-stringify 加输出规则（原样写回、不转义）；在编辑器里是不可拆开的行内节点。`[文字](笔记.md)` 本来就按普通链接保留原写法。
   - 自动转换（2026-12-03 作者试用时发现）：只在"敲下 `]]` 那一下"转换不够，先敲 `[[]]` 再回到中间补写、粘贴进来的文字都不会转换，保存时会被转义成 `\[\[…]]`，后端就认不出互链。改为 `appendTransaction` 插件：正文里出现完整的 `[[…]]` / `【【…】】`（代码块、行内代码、链接里除外）就转成互链节点；光标还在括号里面时先不转换，移出后再转换。验证页里每次都扫整篇，正式实现只扫本次改动附近的文字。
   - 选择：输入 `[[` 或 `【【` 时在光标下方弹出笔记列表（标题来自目录数据），按输入的字筛选，↑↓ 选择、回车或 Tab 插入、Esc 关闭；没有同名笔记时最后一项是"链接到「…」"，插入未解析链接（PRD D7）。组字过程中的回车不处理。
5. 原始 HTML：Milkdown 已作为 `html` 节点原样保留，但不能编辑；要给它做一个可编辑的节点视图，满足 D3"原文块可以直接改"。
6. 粘贴：用 ProseMirror 的 `transformPasted` 去掉外链图片并提示（PRD D6）；"粘贴为纯文本"的撤销入口自己加。
7. 按需加载：编辑器模块在第一次进入编辑态时用 `import()` 加载，阅读页不加载这约 256 KB。
8. 直接在 Vue 组件的 `onMounted` 里创建编辑器，不用 `@milkdown/vue`：少一层封装，生命周期由页面控制。
9. 表格：用 `@milkdown/kit/component/table-block`，通过 `tableBlockConfig` 的 `renderButton` 提供与原型一致的线性图标（加行、加列、删除、左中右对齐、行列拖动手柄），样式按原型自己写（验证页暂借 Crepe 的 `table.css`，正式实现不依赖 `@milkdown/crepe`）。"+"按钮要做成明显的圆形按钮：默认的 16×28 px 透明按钮几乎看不见。新加的列会被写成左对齐 `:-`，要改成不设对齐（PRD 5.5）。
10. 代码块（PRD 5.5，2026-12-03 作者要求语雀式浅色）：
    - 用 `@milkdown/kit/component/code-block`（代码块里嵌一个 CodeMirror 6）：扩展用 CodeMirror 的 `basicSetup`（行号、折叠、语法高亮、括号匹配）加默认键位和 `indentWithTab`，语言列表用 `@codemirror/language-data`（按需加载）。工具栏的语言下拉带搜索，右边是复制。这些包已随 Milkdown 一起安装，正式加依赖时写进 `package.json`。样式按原型自己写：浅灰底、细边框、工具栏常显（参考样式默认鼠标悬停才显示）。
    - 语言写回时统一小写：组件默认写 `LanguageDescription.name`（如 `Go`），要改成小写或第一个别名，保持 `` ```go `` 的惯例。
    - 创建：Milkdown 默认只在 `` ``` `` 后敲空格时转换，补一条回车规则——段落内容是 `` ```语言 ``（或中文输入法的 `···`）时回车转成代码块（验证页已实现）。
    - 退出：用 `trailing` 插件保证文末总有一个空段落；"末尾连按两次回车退出"要在 CodeMirror 里加键位、通过节点视图把光标移回 ProseMirror。验证页还没验证退出（脚本设置的光标 CodeMirror 不认），第 3 部分实现时用真实按键测。
    - 阅读态：渲染器给 `<pre>` 套同样的浅色外观；语法高亮用同一套 Lezer 语法（`@codemirror/language-data` 加载语言后用 `@lezer/highlight` 的 `highlightCode` 生成带样式的片段），保证两种状态的颜色一致；只在文档页用，对话页的代码块样式不变。
    - 不做：代码块名称、主题切换、运行按钮（语雀有，但 Markdown 没有通用写法存名称）。
11. 引用与正文风格：引用用浅灰细竖线加灰字，不用主题蓝；代码块、表格、引用的样式同时用于编辑态和阅读态（PRD D8"同一套正文样式"）。

**已知差异**（可以接受，写进往返测试的例外清单）：

- `===` 下划线式标题改写成 `#` 标题，之后会被识别为小节（变成可以定位的小节）。
- `~~~` 代码围栏改为 ```` ``` ````，`*`、`+` 列表符号改为 `-`，`__粗__` 改为 `**粗**`（都是规范化，渲染不变）。
- 引用里"段落后紧跟列表、再隔空行接嵌套引用"时，列表从紧凑变宽松，只影响列表项间距。
- 从 Markdown 文本粘贴的表格，列对齐会写成 `:-`（左对齐，显示不变）。

### 0.4 作者确认（2026-12-03 通过）

- 中文输入法：作者用微软拼音在本地验证页试过连续输入、选字、删除、段首格式、`【【` 互链选择（组字中的回车不选中笔记）、表格和代码块里输入，全部正常。
- `、` 打开插入菜单、`》` 加空格转引用在验证页没有实现，第 3 部分按"中文状态下 `/` 键打出 `、`、`>` 键打出 `》`"实现，英文的 `/`、`>` 同样可用。
- 第 3 部分把验证代码搬进 `src/editor/` 后删除本地的 `spike/` 目录和启动配置。

---

## 第 1 部分：后端

### 1.1 改动的文件

| 文件 | 改动 |
| --- | --- |
| `backend/app/models/document.py` | `DocumentORM.parent_id` |
| `backend/app/models/operation_event.py` | `OperationEventORM.group_key` |
| `backend/migrations/versions/0010_document_tree.py` | 新迁移 |
| `backend/app/config/settings.py` | `DOCUMENT_MAX_DEPTH = 5` |
| `backend/app/schemas/document.py` | `parent_id`、`DocumentTreeItem`、`DocumentChanges`、`CategoryRename` |
| `backend/app/schemas/operation_event.py` | `AuditGroupRead` |
| `backend/app/repositories/document_repository.py` | 目录查询、按 ID 批量加锁 |
| `backend/app/services/document_service.py` | 父笔记规则、子树联动、删除时上移、分类重命名、目录 |
| `backend/app/services/audit_service.py` | `group_key` 写入、按组分页、按组查询 |
| `backend/app/api/documents.py` | `GET /documents/tree`、`POST /documents/categories/rename`、`X-Edit-Session` 请求头、`DELETE` 返回受影响的笔记 |
| `backend/app/api/audit.py` | `grouped`、`group_key` 参数 |
| `backend/tests/test_document_tree.py` | 新增：父笔记规则、目录、重命名 |
| `backend/tests/test_documents_api.py`、`test_operation_audit.py` | 接口与审计分组 |

`test_migrations.py`（ORM 与迁移一致）和 `test_user_isolation.py`（新路由依赖 `CurrentUserId`）不用改，会自动覆盖新内容。

### 1.2 数据与迁移 `0010_document_tree.py`

`documents`：

```python
# 父笔记；子笔记的分类始终与父笔记相同（PRD D12）。同一用户、不成环、层数由服务层校验。
parent_id: Mapped[int | None] = mapped_column(ForeignKey("documents.id", ondelete="SET NULL"), nullable=True)
```

- 约束 `ck_documents_parent_not_self`：`parent_id IS NULL OR parent_id <> id`。
- 索引 `ix_documents_user_id_parent_id`：`(user_id, parent_id)`。
- `ON DELETE SET NULL` 只是兜底：删除时子笔记的去向由服务层按 PRD D14 先处理，正常情况下外键动作不会触发。

`operation_events`：

```python
# 合并显示用的分组键（PRD D18）：编辑会话 ID，或一次改到多篇笔记的操作 ID；其他事件为空。
group_key: Mapped[str | None] = mapped_column(String(36), nullable=True)
```

- 索引 `ix_operation_events_user_id_group_key`：`(user_id, group_key)`。
- 不新增事件类型：移动、上移、重命名都是 `document_updated`，用 `details.operation` 区分（1.5）。

迁移只加列、约束和索引，已有数据的两列都为空；`downgrade` 按相反顺序删除。

### 1.3 请求与响应模型

```python
class DocumentTreeItem(BaseModel):
    id: int
    title: str
    category: str | None
    parent_id: int | None
    version: int
    created_at: datetime
    updated_at: datetime

class DocumentChanges(BaseModel):
    """一次请求里被连带修改的其他笔记（子树改分类、删除时上移、重命名分类）。"""
    related: list[DocumentTreeItem]

class CategoryRename(BaseModel):
    old_name: str   # 两个都按 _clean_category 清理，清理后不能为空
    new_name: str
```

- `DocumentCreate` 增加 `parent_id: int | None = None`（`gt=0`）。
- `DocumentUpdate` 增加 `parent_id: int | None`；和现有字段一样用 `model_fields_set` 区分"没传"和"显式传 null"（显式 null = 移到分类顶层）。
- `DocumentSummary` 增加 `parent_id`（默认 `None`：改版前存下的幂等回放快照里没有这个字段，回放时不能校验失败）；`DocumentRead` 继承它，并增加 `related: list[DocumentTreeItem] = []`（只有 `PATCH` 的响应会填）。
- `_meta()`（审计快照）增加 `parent_id`。

### 1.4 子笔记规则（`document_service.py`）

结构类操作（带父笔记的新建、改分类、改父笔记、删除有子笔记的笔记、重命名分类）开始时都先取同一个用户级咨询锁 `_LOCK_USER_DOCUMENTS`（新建已经在用），同一用户的结构变更串行执行，两个并发移动不会造出环。

取锁后一次读出本人全部笔记的 `id`、`parent_id`、`category`、`version`（最多 500 行，**不读正文**），在内存里算：

- `depth(x)`：顶层为 1，每往下一层加 1。
- `height(x)`：以 x 为根的子树层数，没有子笔记为 1。
- `subtree(x)`：x 的全部子孙。

校验父笔记 `P`（正在移动的笔记为 `M`，新建时没有 `M`）：

| 情况 | 结果 |
| --- | --- |
| `P` 不存在或不是本人的 | 404"父笔记不存在"（客户端给的 ID 查不到与无权访问一样，CLAUDE.md） |
| `P` 是 `M` 本身或在 `subtree(M)` 里 | 422"不能移到自己或自己的子笔记下面" |
| `depth(P) + height(M)` 超过 `DOCUMENT_MAX_DEPTH`（新建时 `height` 为 1） | 422"子笔记最多 5 层" |

`PATCH` 里分类与父笔记的组合（`M` 为被修改的笔记）：

| 请求 | 结果 |
| --- | --- |
| 只改标题 / 正文 | 与现在相同 |
| `parent_id = P` | `M` 挂到 `P` 下；`M` 和 `subtree(M)` 的分类都改为 `P` 的分类。请求里同时带了与 `P` 不同的 `category` 时返回 422"子笔记的分类与父笔记相同" |
| `parent_id = null`（显式） | `M` 成为顶层；请求带了 `category` 时 `M` 和 `subtree(M)` 改为该分类，否则分类不变 |
| 只改 `category`，`M` 有父笔记 | 等于移出：`parent_id` 置空，`M` 和 `subtree(M)` 改为新分类（PRD D12） |
| 只改 `category`，`M` 是顶层 | `M` 和 `subtree(M)` 改为新分类 |

- `POST` 带 `parent_id` 时，分类取 `P` 的分类；请求里带了不同的 `category` 时同样返回 422。
- 被连带修改的子孙：`version + 1`、`updated_at = now`，用 `update_if_version` 按读到的版本更新（已在锁内，正常不会失败；失败则整个请求 409）；分类改变不重建片段（`search_text` 里没有分类）。
- 每篇被修改的笔记各写一条 `document_updated`；`changed` 可以包含 `parent_id`。
- `PATCH` 响应的 `related` 列出被连带修改的子孙（不含 `M` 本身）。

删除（PRD D14）：取锁 → 删除 `M` 前，把 `M` 的直接子笔记的 `parent_id` 改为 `M.parent_id`（分类本来就相同，不变），各自 `version + 1`、写一条 `document_updated`（`operation = "reparent_on_delete"`）→ 删除 `M`、写 `document_deleted`。`DELETE` 改为返回 200 和 `DocumentChanges`（`related` 为上移的子笔记），不再是 204。

分类重命名（Q1）`rename_category(session, data, *, user_id)`：

- 取锁；找出本人分类等于 `old_name` 的笔记，没有则 404"分类不存在"；`old_name == new_name` 时 409"修改前后没有变化"。
- 新名称已存在时直接合并进去（两个分类的笔记归到同一个分类）。
- 每篇 `category = new_name`、`version + 1`、`updated_at = now`，各写一条 `document_updated`（`operation = "rename_category"`）。返回 `DocumentChanges`。

### 1.5 编辑会话与审计分组键

- `POST /documents`、`PATCH /documents/{id}` 接受可选请求头 `X-Edit-Session`（UUID，格式不对返回 422），用法同现有的 `Idempotency-Key`：`edit_session: UUID | None = Header(default=None, alias="X-Edit-Session")`。开发环境走 Vite 代理、线上走 Caddy，都是同源，自定义请求头不涉及跨域配置。
- 每条事件的 `group_key`：
  - 本次请求会改到多篇笔记（1.4 里的子树联动、删除时上移、重命名分类）或改了分类、父笔记：服务层生成一个新的 `uuid4`，本次请求写的**所有**事件共用它，不用请求头里的编辑会话（结构变更单独成组，不混进编辑会话那一组）；`details.operation` 分别为 `move`、`reparent_on_delete`、`rename_category`。
  - 其他情况：用请求头里的编辑会话 ID；没有请求头则为空。
  - 幂等回放（`Idempotency-Key` 命中）不写事件，不受影响。
- `record_document_event(..., group_key: str | None = None)`；`_add_event` 写入该列。任务、提案事件不传，保持为空。

### 1.6 审计按组分页（`audit_service.py`）

`page_events(..., grouped: bool = False)`。`grouped=False` 时与现在完全相同（留痕页以外的调用不受影响）。`grouped=True` 时按组分页：

```python
key = func.coalesce(OperationEventORM.group_key, cast(OperationEventORM.id, String))
groups = (
    select(key.label("key"), func.max(OperationEventORM.id).label("last_id"),
           func.min(OperationEventORM.id).label("first_id"), func.count().label("size"))
    .where(*conditions)                      # 与现在相同的过滤条件，含 id <= anchor_id
    .group_by(key)
    .order_by(desc("last_id"))
    .offset((page - 1) * page_size).limit(page_size)
)
```

- 总数为分组个数：`select(func.count()).select_from(select(key).where(*conditions).group_by(key).subquery())`。
- 再一次取出这一页各组的全部事件：`group_key IN (本页的非空键)` 或 `id IN (本页单条事件的 id)`，加上同样的过滤条件，按组归拢。
- 每组输出一条 `OperationEventRead`：取组内**最新**的事件，增加 `group: AuditGroupRead | None`（组内只有一条事件时为空）：

```python
class AuditGroupRead(BaseModel):
    key: str
    size: int                       # 组内事件数
    first_at: datetime              # 最早一条的时间
    document_count: int             # 涉及几篇笔记
    operation: str | None           # move / reparent_on_delete / rename_category / None（编辑会话）
    has_created: bool               # 组内有 document_created（新建后接着编辑）
    before: dict | None             # 最早一条的 details.before（新建时为空）
    changed: list[str]              # 组内各条 changed 的并集
```

- `OperationEventRead` 另外直接带上自己的 `group_key`（逐条列出时也能看出属于哪一组）。
- 筛选与分组的关系：先过滤再分组。比如选了"文档"类别时，组里只有文档事件。
- `list_events` 增加 `group_key` 参数，留痕页展开一组时用它取逐条记录。`/audit/events/page` 增加 `grouped`，`/audit/events` 增加 `group_key`。
- `summary` 不变，仍按事件条数统计。

### 1.7 目录接口与路由（`api/documents.py`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/documents/tree` | `list[DocumentTreeItem]`，按 `created_at, id` 排序。仓储只查这几列（`select(DocumentORM.id, ...)`），**不加载正文**：500 篇 × 50,000 字的正文不能为了目录读出来 |
| POST | `/documents` | 增加 `parent_id`、`X-Edit-Session` |
| PATCH | `/documents/{id}` | 增加 `parent_id`、`X-Edit-Session`；响应 `DocumentRead` 带 `related` |
| DELETE | `/documents/{id}` | 200 + `DocumentChanges` |
| POST | `/documents/categories/rename` | `CategoryRename` → `DocumentChanges` |

- `/documents/tree` 必须注册在 `/{document_id}` 之前，否则 `tree` 会被当成文档 ID 校验失败（422）。
- 旧的 `GET /documents`（分页列表）和 `GET /documents/categories` 在第 4 部分确认前端不再调用后删除；Agent 的 `list_documents` 工具直接调用 `document_repository.list_documents`，仓储函数保留。PRD 第 6 节把 `/documents/categories` 列为"不变"，那是指本阶段不改它的行为；前端改用目录数据后它不再有调用方，按 CLAUDE.md 清理不再使用的接口。

### 1.8 实施步骤

1. 模型、设置、迁移 `0010`；跑 `test_migrations.py`。
2. 仓储：`list_tree`（只查元数据列）、按 ID 列表批量 `FOR UPDATE`。
3. 服务：父笔记校验与 1.4 的组合规则、子树联动、删除时上移、分类重命名；`_meta` 加 `parent_id`。
4. 审计：`group_key` 写入、1.5 的分组键规则、1.6 的按组分页与按组查询。
5. 路由与模型；跑后端全部测试和 PostgreSQL 冒烟。

### 1.9 验收

- 父笔记：别人的笔记 404；挂到自己 / 子孙 422；第 6 层 422；新建子笔记的分类取父笔记；带不同分类 422。
- 联动：改父笔记分类时整棵子树一起改且各自版本加 1；给子笔记改分类即移出；显式 `parent_id = null` 移到顶层；`related` 内容正确。
- 删除：子笔记上移一级，分类不变，版本加 1；顶层笔记被删时子笔记成为顶层；`DELETE` 返回 `related`。
- 重命名：不存在 404、同名 409、合并到已有分类；每篇一条事件。
- 审计：同一编辑会话的多次保存同组；结构变更不用编辑会话、自成一组；按组分页的条数、总数、展开；过滤后再分组；`grouped=False` 与改动前结果相同。
- `/documents/tree` 不返回正文、只返回本人的笔记、在 `/{document_id}` 之前匹配。
- 并发：两个请求同时互相移动（A 到 B 下、B 到 A 下），结果不成环（咨询锁串行）。

---

## 第 2 部分：前端框架

### 2.1 改动的文件

| 文件 | 改动 |
| --- | --- |
| `src/router.ts` | 资料库嵌套路由、`RouteMeta.workspace` |
| `src/App.vue`、`src/style.css` | 全宽工作区布局：资料库页不显示页脚、不限制最大宽度 |
| `src/api.ts` | `documentTree`、`renameCategory`、`createDocument` / `updateDocument` 增加 `parent_id` 与编辑会话请求头、`deleteDocument` 返回 `related` |
| `src/library.ts` | 新增：目录数据（2.3） |
| `src/views/library/LibraryLayout.vue` | 新增：左侧目录 + 主区 |
| `src/views/library/LibraryHome.vue`、`LibraryCategory.vue`、`LibrarySearch.vue` | 新增：首页、分类页、搜索结果页 |
| `src/views/DocumentPage.vue` | 改为工作区里的文档页：顶部栏、阅读态、大纲、Markdown 源码；第 2 部分期间"编辑"仍打开旧弹窗，第 3 部分换成原地编辑态 |
| `src/components/library/*` | 新增：`LibrarySidebar`、`TreeNode`（递归）、`CategoryCard`、`MoveDialog`、`DocumentOutline` |
| `src/views/LibraryPage.vue`、`src/components/DocumentEditor.vue` | 第 4 部分删除。`LibraryPage.vue` 在第 2 部分不再挂路由；`DocumentEditor.vue` 在第 3 部分之前仍用于编辑和新建，保证每一部分提交后都能正常使用 |

### 2.2 路由与布局

```ts
{ path: '/library', component: LibraryLayout, meta: { workspace: true }, children: [
  { path: '', component: LibraryHome },
  { path: 'category/:name', component: LibraryCategory },   // name 用 encodeURIComponent
  { path: 'uncategorized', component: LibraryCategory },     // 未分类
  { path: 'search', component: LibrarySearch },               // ?q=
  { path: 'new', component: DocumentPage },                   // ?category=&parent=，第一次保存后 replace 成 /library/:id
  { path: ':id(\\d+)', component: DocumentPage },
] },
```

- `RouteMeta` 增加 `workspace?: boolean`。`App.vue` 遇到它时给外壳加 `site-shell--workspace`：去掉最大宽度和左右留白，主区高度为 `100vh - 顶栏高度`，不渲染页脚；备案号移到左侧目录底部（和隐私说明放在一起）。顶部导航不变（PRD D17）。
- 窄屏（≤900 px）：目录为抽屉，主区左上角显示打开目录的按钮。

### 2.3 目录数据（`library.ts`）

与 `state.ts` 相同的写法（`reactive` 对象 + 函数，不引入 Pinia）：

```ts
export const library = reactive({
  items: new Map<number, DocumentTreeItem>(),
  loaded: false,
  draft: null as { category: string | null; parentId: number | null; title: string } | null, // 未保存的新建笔记
})
export async function loadTree(force = false): Promise<void>
export function upsert(item: DocumentTreeItem): void
export function applyRelated(related: DocumentTreeItem[]): void
export function remove(id: number): void
// 派生：分类列表（按名称排序，未分类最后）、某分类的顶层笔记、某笔记的子笔记（按 created_at, id）、
// 最近更新的 n 篇、祖先链（面包屑）、depth / height（"移动到…"置灰判断）
```

- 进入任何资料库页面时 `loadTree()`（已加载则跳过）；结构类操作（移动、删除、重命名）之后用返回的 `related` 更新，不重新拉取；新建、保存成功后 `upsert` 接口返回值。
- 正在编辑的笔记出现在 `related` 里时（例如编辑子笔记时在目录里删掉了它的父笔记），只更新它的版本号、分类和父笔记，不动编辑器里的内容：结构变更不改正文，采用新版本号不会覆盖别人的修改，也避免下一次自动保存误报 409。只有**本页发起的**结构操作返回的 `related` 才这样处理。
- 未保存的新建笔记由 `draft` 表示，目录在对应位置显示一条"无标题文档"（PRD D10），保存成功后转成正式条目。

### 2.4 左侧目录

按 PRD 5.3 实现。要点：

- 分类行点箭头切换折叠，点名称 `router.push` 到分类页；笔记行点箭头切换子笔记折叠。折叠状态存 `localStorage`（键 `library-tree-collapsed`，只是界面偏好，不上传）。
- 悬停按钮和"…"菜单的项目与原型一致；"重命名"进入该笔记的编辑态并选中标题。
- 当前路由对应的分类或笔记高亮；打开笔记时自动展开它的祖先。
- 保存失败（3.2 的 `failed` / `conflict`）的笔记旁显示提示点。

### 2.5 首页、分类页、搜索页

- 首页、分类页按 PRD 5.1、5.2，数据全部来自 `library`。"最近编辑"的收起状态存 `localStorage`。
- 搜索页沿用现有 `/documents/search` 和 `LibraryPage.vue` 里的高亮函数（挪到 `src/library.ts` 或单独文件），地址带 `?q=`，可以前进后退；左侧搜索框输入（防抖 300 ms）时 `router.replace` 到搜索页，清空时回到进入搜索前的页面。点结果进入文档页，沿用现有的 `?h=&q=&from=search` 定位参数。

### 2.6 文档页：阅读态

- 正文、定位、互链跳转、图片：原样沿用 `renderDocument`、`documentLocate.ts` 和现有 `DocumentPage.vue` 的逻辑（PRD D8）。
- 新增：顶部栏（面包屑来自 `library` 的祖先链）、标题区（分类、更新时间、字数）、右侧大纲（`rendered.headings` 中 1–4 级，滚动时高亮）、Markdown 源码面板（只读，显示 `content` 和"字符数 / 上限"）、"…"菜单（导出 `.md` 用 `Blob` 下载、新建子笔记、移动到…、删除、快捷键说明）。
- 正文宽度"适中 / 宽"存 `localStorage`。
- 第 2 部分期间"编辑""新建"仍打开旧弹窗 `DocumentEditor.vue`（保存后用返回值更新 `library`），第 3 部分换成原地编辑态。

### 2.7 "移动到…"选择框

- 列出分类及其笔记树；可选"某分类（顶层）"或"某篇笔记"。置灰：当前笔记和它的子孙、`depth(目标) + height(当前) > 5` 的笔记、当前所在的位置。
- 确定后调用 `PATCH`（`parent_id` 或 `category` + `parent_id: null`），用 `related` 和返回值更新目录。
- 顶部可以输入新分类名，移到这个分类的顶层（4.6）。

### 2.8 实施步骤

1. 路由、`workspace` 布局、`library.ts`、接口封装。
2. 左侧目录、首页、分类页、搜索页。
3. 文档页阅读态改版、"移动到…"、删除和重命名分类的入口。
4. `npm run build`；浏览器里走一遍 PRD 5.1–5.4、5.6、5.7（编辑除外）。

### 2.9 验收

- 刷新、前进、后退后停在原来的首页 / 分类页 / 搜索页 / 文档页。
- 目录、首页、分类页的分组和父子关系与后端一致；移动、删除、重命名后不刷新页面也正确。
- 来源卡片、互链、搜索结果进入文档页的定位与之前一致（文档 spec 4.14 的定位清单）。
- 窄屏下目录抽屉可用。

### 2.10 实施结果（2026-12-03）

在临时库里用浏览器走查：首页、分类页、搜索页（输入、后退、清空回到原页面）、文档页（面包屑、大纲滚动高亮与跳转、源码面板、宽版、"返回对话"、互链、搜索定位）、目录"…"菜单与右键、"移动到…"（置灰规则、移到分类顶层时子树分类跟着改）、删除带子笔记的笔记（子笔记上移、跳回分类页）、重命名分类（地址跟着换）、新建子笔记、重命名、`Ctrl+\`、窄屏抽屉，结果与上面各节一致。导入 `.md` 的逻辑原样从旧资料库页搬到 `libraryActions.ts`，没有在浏览器里重新走。

与上面各节的差异：

- `/library/new` 路由和 `library.draft`（2.2、2.3）随原地编辑态放到第 3 部分；第 2 部分新建、导入、编辑仍用旧弹窗 `DocumentEditor.vue`（标了 `TEMP`）。弹窗去掉了"删除笔记"按钮，删除统一走"…"菜单（会提示子笔记上移）；新建子笔记时分类锁定为父笔记的分类，请求里不带 `category`。
- 2.3 的"正在编辑的笔记出现在 `related` 里"：第 2 部分只有阅读态，文档页发现目录里的版本号比自己新时重新取一次全文即可；只更新元数据、不动编辑器内容的规则在第 3 部分实现。
- 2.4 的"保存失败提示点"和 2.6"…"菜单里的"快捷键说明"依赖编辑态，放到第 3 部分。
- 折叠状态、目录收起、最近编辑收起、大纲 / 源码、宽版统一存在 `localStorage` 的 `liuhen.library.ui.<用户 ID>`（按用户分开），不是 2.4 写的 `library-tree-collapsed`。
- 组件：没有单独的 `CategoryCard`、`DocumentOutline`（分别写在首页和文档页里）；新增浮动菜单 `PopMenu.vue`；菜单、新建弹窗、"移动到…"由 `LibraryLayout.vue` 统一渲染，状态和操作在 `src/libraryActions.ts`。
- 资料库路由改为按需加载：页面导入 `libraryActions.ts`，它要用 `router` 跳转，静态导入会形成循环（开发时热更新报错）。
- `LibraryPage.vue` 在第 2 部分直接删除（原计划第 4 部分），导入和搜索高亮已搬走。前端不再调用 `GET /documents`、`GET /documents/categories`，两个接口仍按 4.2 在第 4 部分删除。

---

## 第 3 部分：编辑器与自动保存

3.1–3.3 与编辑器内核无关，先写；编辑器本身（节点、输入规则、菜单、粘贴、原文块）在第 0 部分有结论后补写为 3.4 起的各节。

### 3.1 编辑态的进入与退出

- 阅读态点"编辑"：记下视口顶部所在的小节，挂载编辑器、载入 `content`，滚动到同一小节，光标放在该段开头（PRD D8）。载入后编辑器内部的规范化**不算修改**：以"载入后第一次输出的 Markdown"作为比较基准，只有用户操作产生的变化才标记为有修改（PRD D4）。
- 生成编辑会话 ID：`crypto.randomUUID()`，这次编辑期间的保存都带 `X-Edit-Session`；点"完成"后清空，下次进入编辑重新生成。新建页（`/library/new`）进入时就生成。
- 点"完成"：立即保存（3.2），成功后卸载编辑器，用 `PATCH` 返回的 `DocumentRead` 重新渲染阅读态；失败则留在编辑态。

### 3.2 自动保存（`useAutosave.ts`）

状态：`saved`、`dirty`、`saving`、`retrying`、`failed`、`conflict`（409 版本过旧）、`deleted`（404）、`invalid`（422）。顶部栏显示：编辑中 / 保存中… / 已保存 / 保存失败（PRD D9）。

```
onChange()            → dirty；重置 1.5 s 计时；距离上次保存成功超过 10 s 时立即保存
flush()               → 立即保存，返回 Promise<boolean>（保存后是否已没有未保存的修改）
保存中又有修改         → 记下，当前请求返回后用新版本号接着保存
```

- **比较**：发送前按后端的归一化处理（`\r\n` / `\r` 换成 `\n`、去掉末尾空白），标题去掉首尾空白、为空时用"无标题文档"；与上次保存成功的值相同的字段不发送，全部相同则直接回到 `saved`，不发请求（后端对"没有变化"返回 409）。正文的"上次保存的值"在刚进入编辑态时取 3.1 的载入基准（编辑器第一次输出的 Markdown），所以改了又改回原样不会仅因规范化而保存。
- **新建**：还没有 ID 时发 `POST`（带 `Idempotency-Key`、`parent_id`、`category`、编辑会话），成功后 `router.replace` 到 `/library/:id`，`library.draft` 转成正式条目。`POST` 遇到网络错误时，用**同一个请求体和同一个幂等键**重试，直到得到明确结果，再用 `PATCH` 保存之后的修改，避免"超时但其实已创建"时重复建出两篇。
- **修改**：`PATCH` 带 `If-Match`。成功后更新版本号、上次保存的值、目录条目。
- **失败**：
  - 网络错误、5xx：间隔 2 s、5 s、10 s 自动重试 3 次，仍失败进入 `failed`，显示"保存失败 · 重试"；用户继续输入也会触发重试。
  - 409 版本过旧：进入 `conflict`，停止自动保存，顶部提示"这篇笔记已在别处修改"，提供"复制我的内容"（复制当前 Markdown）和"加载最新版本"（重新取详情、丢弃本地修改、回到阅读态）。
  - 404：进入 `deleted`，提示"这篇笔记已被删除"，可以复制内容。
  - 422：进入 `invalid`，状态栏显示后端给的原因（如超长），等下一次修改再试。
- **离开**：`onBeforeRouteLeave` 里 `await flush()`；返回 `false` 时弹窗"继续编辑 / 放弃修改 / 重试保存"（`conflict`、`deleted` 时没有"重试保存"）。`visibilitychange` 变为隐藏时调用 `flush()`（不等待结果）。`beforeunload` 时只要状态不是 `saved` 就 `preventDefault()`，由浏览器弹出离开确认。
- **图片上传中**：编辑器里还有上传中的图片时暂缓保存，状态显示"等待图片上传…"，上传完成后再保存（与原型一致）。

### 3.3 Markdown 往返测试（Q5）

- `devDependencies` 增加 `vitest`，以及内核需要的 DOM 环境（`jsdom`）；`package.json` 增加 `"test": "vitest run"`。只测往返，不测组件和页面。
- `src/editor/roundtrip.test.ts`：样例放在 `src/editor/__samples__/`（第 0 部分的样例集，真实笔记只放作者同意入库的）。每篇断言 `renderDocument(原文).html === renderDocument(往返输出).html`，原文块样例另外断言输出与原文逐字相同。
- 第 3 部分完成时，CLAUDE.md 的"常用验证"增加 `npm --prefix frontend/app run test`。

### 3.4 文件与依赖

- 依赖：`@milkdown/kit`、`codemirror`、`@codemirror/{view,state,commands,language,language-data}`、`@lezer/highlight`、`remark-frontmatter`；开发依赖 `vitest`、`jsdom`。不用 `@milkdown/crepe`、`@milkdown/vue`。
- `src/editor/`（编辑器内核，第一次进入编辑态时 `import()`，阅读页不加载）：
  - `index.ts`：`createMarkdownEditor(root, options)`，返回控制器：`getMarkdown()`、`run(命令)`、`active()`（工具栏高亮用的当前格式）、`focusLine(行号)`、`insertImages(files)`、`destroy()`。选项里传目录标题、`onChange`、浮层回调（插入菜单、互链选择、选区、链接、互链、原文块）。
  - `markdown.ts`：互链和 front matter 的 remark 插件与节点（0.3 第 3、4 项），列表符号、去掉空行插件；往返测试和编辑器共用。
  - `plugins.ts`：互链自动转换、触发检测（插入菜单、互链选择）、代码块回车、粘贴处理、快捷键。
  - `views.ts`：节点视图——图片（下方是说明输入框）、原始 HTML 原文块、互链（区分已解析 / 未解析）。
  - `highlight.ts`：阅读态代码高亮（0.3 第 10 项）。
  - `editor.css`：编辑态正文、表格、代码块、浮层样式。
- `src/components/editor/`：`DocEditor.vue`（挂载编辑器、渲染浮层）、`EditorToolbar.vue`、`EditorPopovers.vue`（插入菜单、互链选择、选区工具栏、链接、互链、原文块编辑）、`LeaveDialog.vue`。
- `src/useAutosave.ts`（3.2）；`DocumentPage.vue` 负责阅读态 / 编辑态切换、标题和分类、横幅。

### 3.5 输入与浮层

- **插入菜单**：在段首或空格后输入 `/` 或 `、` 时打开，菜单项与原型一致，带拼音首字母关键词（`bt` 找标题）；继续输入的文字用来筛选，↑↓、回车、Esc；选中后删掉触发文字再执行。块手柄的 `+` 在当前块后插入空段落并打开同一个菜单。
- **互链选择**：`[[` / `【【` 触发（0.3 第 4 项），标题来自 `library`，排除当前笔记，最近更新的在前；没有完全同名时最后一项"链接到「…」"。
- **段首转换**：preset 自带 `#`、`-`、`1.`、`>` 加空格；补 `》` 加空格转引用、`` ``` `` / `···` 加语言后回车转代码块（0.3 第 10 项）、`---` 回车转分割线。组字过程中（`isComposing` 或 keyCode 229）不处理回车、方向键。
- **选区工具栏**：选中文字（不在代码块里）时出现在选区上方：加粗、斜体、删除线、行内代码、链接、标题 1–3、引用。
- **块手柄**：鼠标在正文块上时，块左侧出现 `+` 和 `⋮⋮`；`⋮⋮` 弹出"转换为 正文 / 标题 1–3 / 无序列表 / 有序列表 / 引用 / 代码块"和"删除"。只作用于顶层块；不做拖拽排序。
- **链接**：`Ctrl+K` 或工具栏打开输入框；地址只接受 `http(s)://`、`mailto:` 和以 `/` 开头的站内地址，省略协议时补 `https://`。点击正文里的链接弹出"打开 / 编辑 / 移除"。
- **互链**：编辑态按目录数据判断是否已解析：去掉 `|显示文字` 和 `#小节` 后与某篇笔记标题相同即为已解析。点击弹出"打开 / 移除"，未解析的弹出"新建这篇 / 移除"；"新建这篇"进入 `/library/new?parent=当前笔记&title=标题`。
- **图片**：commonmark 的 `image` 节点加节点视图，图片下方的说明输入框就是 alt（旧 D25），提示"写一句图片说明，AI 只能通过说明找到这张图"。粘贴、拖入或菜单选择图片：先插入 `blob:` 地址的图片显示"上传中"，上传成功换成正式地址，失败删除并提示。文档里还有 `blob:` 图片时自动保存暂缓（3.2）。类型和大小限制同旧 D21。
- **原始 HTML**：`html` 节点的节点视图显示为灰底等宽的原文块，点击弹出文本框修改，原样写回（D3）。front matter 是"文档属性"块，只能改文字。
- **粘贴**（D6）：Markdown 文本由 clipboard 插件解析；解析后显示"已按 Markdown 转换 · 改为纯文本"，点击撤销这次粘贴并插入原文字。富文本里不是站内图片地址（`/documents/images/` 开头）的图片去掉，提示"先保存图片，再粘贴或拖进来"。选中文字后粘贴单个网址变成链接。代码块里由 CodeMirror 只粘贴纯文本。
- **快捷键**：preset 已有 `Ctrl+B/I/E`、`Ctrl+Alt+0～3`、列表里的 `Tab` / `Shift+Tab`；补 `Ctrl+Shift+X`（删除线）、`Ctrl+K`（链接）、`Ctrl+S`（立即保存，阻止浏览器另存为）。

### 3.6 新建与导入

- 路由改为 `:id(\\d+|new)`，新建与文档页是同一个组件实例，第一次保存后 `router.replace` 到 `/library/:id` 不会重新挂载编辑器；文档页在地址里的 ID 等于正在编辑的笔记时不重新加载。
- `/library/new?category=&parent=&title=`：进入即为编辑态，光标在标题上；`library.draft` 让目录在对应位置显示"无标题文档"（随标题输入更新），离开时清掉。什么都没写（标题和正文都为空）就离开不创建。
- 导入（D11）：读取、上传图片、替换引用后直接 `POST` 创建，然后进入 `/library/:id?edit=1` 的编辑态；正文里还没上传的本地图片在编辑态顶部横幅里列出，可以选择文件补上，上传失败的附上原因（4.6）。
- "重命名"进入编辑态并选中标题（`?edit=title`）。
- 删除旧的 `DocumentEditor.vue` 和它的样式，去掉第 2 部分的 `TEMP` 标记。

### 3.7 阅读态代码高亮

- `highlight.ts`：对正文里的 `pre > code.language-*`，用 `@codemirror/language-data` 按语言名加载语法，用 `@lezer/highlight` 的 `highlightCode` 和 `classHighlighter` 生成带 `tok-*` 类名的片段，替换 `<code>` 的内容（只生成文本节点和 `span`，不经过 `innerHTML`）。没有代码块的笔记不加载。
- 编辑态的 CodeMirror 同样用 `classHighlighter`，两种状态共用一套 `tok-*` 颜色。

### 3.8 验收

- 3.1–3.7 的行为在浏览器里逐项走查：进入 / 退出编辑、标题和分类、工具栏高亮、插入菜单（含 `、`）、互链选择与点击、选区工具栏、块手柄、链接、图片上传和说明、原文块、粘贴三种情况、快捷键、自动保存的六种状态（用临时库制造 409、404、422 和断网）、离开确认、新建与导入、代码块高亮。
- `npm --prefix frontend/app run test` 往返测试通过；`npm --prefix frontend/app run build` 通过。

### 3.9 实施结果（2026-12-03）

在临时库里用浏览器按 3.8 逐项走查（409、404、422 和断网都制造过），结果与 3.1–3.7 一致，差异见下。往返测试 34 个通过（31 篇样例，另有"新建表格不设列对齐""新建的嵌套列表是紧凑的"两项），`npm run build` 通过。编辑器单独打包、第一次进入编辑态时加载，614 kB（gzip 190 kB）。正式编辑器里的中文输入法（`、` 打开菜单、`》` 转引用、`【【` 互链、组字中回车）由作者用微软拼音手动确认（2026-12-03）。

走查中发现并已修复：

- 编辑器里新建的、带子列表的列表项写成宽松列表（阅读页每项多一层段落，间距变大）：列表项的 `spread` 默认改为 `false`。要扩展 gfm 改过的列表项（任务列表），直接扩展 commonmark 的会丢掉任务列表。
- 表格按列宽补空格：补齐按字符数算，中文列反而不齐，改一格就改动整张表的源码。改为不补齐（`tablePipeAlign: false`）。
- 标题里有互链时，编辑态大纲的标题文字缺了互链：互链节点补 `leafText`（有 `|显示文字` 时取显示文字）。
- 编辑态会自动加载外链图片：与阅读页共用 `imagePlaceholder`，外链显示"外部图片：说明"，本地路径显示"图片未上传：文件名"，加载失败显示"图片无法显示"；图片说明输入框加最小宽度。
- 粘贴带外链图片的网页内容时，只有图片的段落去掉后留下空段落：整段去掉，开放深度按 `Slice.maxOpen` 重算。
- 编辑态删除这篇笔记、或打开已被删除的笔记（404）后，左侧目录没有刷新。
- 点"完成"保存失败时没有任何提示：留在编辑态，提示"没有保存成功，修改还在页面上：原因"，之后保存成功时自动消失。离开确认里的原因去掉重复的句号。
- 422 的原因带着 Pydantic 的 `Value error, ` 前缀：前端显示时去掉。
- 窗口宽于 1376 px 时工作区两侧被裁掉：外壳限宽且 `overflow: hidden`，工作区用 `100vw` 加负边距撑开的写法会被裁，还能被程序滚动。改为工作区页面的外壳不限宽、不留边距，顶部栏仍与其他页面同宽对齐。
- 进入 `/library/new` 时目录里没有"无标题文档"草稿条目：监听写在初始化之后，错过了第一次赋值，改为立即执行。
- 标题输入框聚焦时出现浏览器默认的焦点框：去掉。

与上面各节的差异：

- 3.1、3.4：进入编辑态按视口顶部的小节定位，控制器提供 `placeCursor(小节序号)`，把光标放在该小节的标题上，不是 `focusLine(行号)`。浮层、块手柄、互链、链接都通过控制器操作，方法比 3.4 列的多。
- 3.2：10 s 规则实现为"持续输入时，最早一次未保存的修改最多等 10 s"（`MAX_WAIT_MS`）。改分类不等 1.5 s，立即保存。编辑时目录里这篇笔记的版本号变大（在别处移动了它、删除了它的父笔记）：取一次详情，标题和正文与上次保存的相同、只有结构变化时，接受新版本号和分类（`adopt`），否则留给下次保存按 409 处理。
- 3.4：工具栏由 `DocEditor.vue` 用 `Teleport` 放进页面顶部栏，编辑器就绪后发出 `ready` 把控制器交给文档页。另有 `ShortcutsDialog.vue`（快捷键说明）、`blocks.ts`（块类型名称）、`DraftRow.vue`（目录里的草稿条目）。
- 3.5：
  - `---` 输入第三个 `-` 时就转成分割线（preset 自带的输入规则），不等回车。分割线保存为 `***`：写成 `---` 时，以分割线开头的笔记再打开会被当成 front matter。
  - 粘贴后的"已按 Markdown 转换 · 改为纯文本"用编辑器自己的提示条（`.ed-notice`），不占页面横幅。
  - 上传结果记在插件状态里：上传完成前撤销、再重做，`blob:` 图片也会换成正式地址。

已知问题（不影响使用，暂不处理）：

- 阅读态大纲显示标题的 Markdown 原文（如 `**粗**`、`[[标题|文字]]`），编辑态大纲显示渲染后的文字；第 2 部分起就是这样。
- 编辑时留的空段落保存后变成多余的空行，重新打开后消失（Markdown 表达不了空段落，见 `markdown.ts`）；块手柄 `+` 打开菜单后按 Esc，会留下一个空段落。
- 编辑态点大纲只滚动到该小节，不移动光标。

---

## 第 4 部分：留痕页与收尾

### 4.1 留痕页合并显示

- 留痕页请求 `/audit/events/page` 时带 `grouped=true`。有 `group` 的行按下表显示，点"展开"用 `/audit/events?group_key=` 取出逐条记录，按现有的单条格式列出。

| 组 | 标题 | 说明行 |
| --- | --- | --- |
| 编辑会话，`has_created` | 新建笔记「标题」 | 保存 N 次 · 起止时间 · 正文 X 字 |
| 编辑会话 | 编辑笔记「标题」 | 保存 N 次 · 起止时间 · 改了 `changed`（标题、分类：旧 → 新；正文：字数变化） |
| `move` | 移动笔记「标题」 | 从「旧分类 / 旧父笔记」到「新…」，连带 N 篇子笔记 |
| `reparent_on_delete` | 删除笔记「标题」 | N 篇子笔记移到上一级 |
| `rename_category` | 重命名分类 | 「旧名」→「新名」，N 篇笔记 |

- 字数和"旧 → 新"取 `group.before` 与组内最新一条的 `details.after`；标题取组内最新一条的 `subject_title`。
- 没有 `group` 的事件按现有方式显示。

### 4.2 清理

- 前端：删除 `LibraryPage.vue`、`DocumentEditor.vue`、只被它们使用的样式和 `api.ts` 方法（`documents`、`documentCategories`）。
- 后端：删除 `GET /documents`、`GET /documents/categories` 及只被它们使用的服务函数和模型（`DocumentListPage` 等）；保留 Agent 工具用到的仓储函数。删除前 `grep` 确认没有其他调用方。
- `grep -rn "TEMP("` 无遗留。

### 4.3 文档与部署

- 更新 `docs/项目进度.md`（已实现、当前阶段）、`backend/README.md`（接口列表）、`frontend/app/README.md`（测试命令）。
- 部署：迁移 0009 → 0010，上线前按 `deploy/README.md` 备份数据库；Caddy 现有的 `/documents/*` 路由已覆盖新接口。
- 测评：Agent 不变，不重跑（PRD D19、第 10 节）。如果实现中改到了工具或工具背后服务的返回结果，按 CLAUDE.md 全量重跑。

### 4.4 验收

- 后端全部测试、PostgreSQL 冒烟、`npm run build`、`npm run test` 通过。
- PRD 第 11 节的手动清单：输入法、粘贴、自动保存的各种失败、两个标签页冲突、定位四种结果、窄屏。
- 作者用真实笔记试用：新建、子笔记、移动、删除父笔记、分类重命名、导入带图片的笔记，看留痕页的合并显示；在对话里问一个问题，点来源卡片确认定位正确。

### 4.5 实施结果（2026-12-03）

在临时库里造了各种笔记事件：新建后接着编辑、编辑已有笔记、跨天的编辑会话、超过 100 次保存的编辑会话、移动带子孙的笔记、同分类内换父笔记、删除带子笔记和不带子笔记的笔记、重命名分类。然后在浏览器里走查留痕页：合并行的标题、说明行、状态和链接，"展开"后的逐条记录，"文档"筛选，任务事件的"轨迹"不受影响，窄屏布局。后端测试 435 个、PostgreSQL 冒烟、`npm run test`（34 个）、`npm run build` 都通过，`TEMP(` 无遗留。PRD 第 11 节的手动清单在第 2、3 部分走查过（输入法由作者确认，见 3.9）。

与上面各节的差异：

- 4.1"标题取组内最新一条"：移动带子孙的笔记时，先写被移动的笔记、后写子孙，最新一条是最后一篇子孙，标题和"移到哪里"都会错。后端改为移动的组用组内最早一条（被移动的那篇）作代表（`audit_service._representative`），其余组仍取最新一条；删除时上移的组里删除事件最后写入，正好是代表。
- 编辑会话的标题取最新一条的 `details.after.title`，会话里改过标题时显示改后的标题；不用 `subject_title`，因为修改事件的 `subject_title` 是改之前的标题。
- 结构操作按 `details.operation` 判断，没有成组的单条事件也按 4.1 显示：同分类内换父笔记、分类里只有一篇笔记时改名，都只有一条事件。
- 父笔记标题从目录数据（`library.ts`）里查；父笔记已删除时，从已加载的记录里找标题，找不到显示"笔记 #ID"。
- 展开一组最多列出最近 100 条（`/audit/events` 的上限），超过时注明"只列出最近 100 条"。
- 4.2：前端的旧页面和方法在第 2、3 部分已删除。后端同时去掉了只被旧列表接口使用的 `document_repository.list_categories`、`list_documents` 的游标参数 `before`、`count_documents` 的分类参数；Agent 的 `list_documents` 工具不用这些参数，行为不变。
- 首页"最近动态"把笔记事件显示为"小记记录了一次操作"（文档管理上线起就有），改为"你新建 / 修改 / 删除了一篇笔记"。
- 4.3：`backend/README.md` 原来没有资料库接口，补上资料库与留痕页接口；`frontend/app/README.md` 的资料库一节按新页面重写。

待完成：4.4 第三项，作者用真实笔记试用。上线步骤见 `docs/项目进度.md` 的"待验证与待办"。

### 4.6 作者试用反馈的改进（2026-12-03）

作者试用时反馈两件事：没有地方新建分类、分类名改不了；从别处复制来的 Markdown，图片带不过来。原因：

- 分类是笔记上的文字（PRD D15），原来只能在编辑态的分类标签里输入新名字，入口不好找。有名字的分类可以在目录分类行的"…"菜单里重命名；"未分类"表示没有分类，不能重命名。
- 复制来的 Markdown 里，图片大多是本地路径（`./img/x.png`、`![[x.png]]`、`C:\…\x.png`），浏览器读不到这些文件。外链图片按 D6 ④ 不下载。

改了三处：

1. **新建分类**（PRD D15）：`libraryActions.newCategory` 和 `newCategoryMenuItems`。
   - 入口有两个：目录"新建笔记"下拉里的"新建分类…"，首页"我的分类"右侧的"新建分类"。
   - 都弹出输入框，回车后进入 `/library/new?category=名称`。名称已经存在时，提示"已经有了，在这个分类下新建笔记"。
   - 仍然不保存空分类：第一篇笔记保存后，分类才出现在目录里。
2. **移到新分类**（PRD D13）：`MoveDialog.vue` 顶部加一个输入框。
   - 输入框里有内容时，它就是选中的目标（`{ category: 名称 }`），按回车或点"移动"执行。
   - 输入的正好是当前所在的分类，而且这篇是顶层笔记时，显示"已经在这里"，"移动"不能点。
3. **补上本地图片**（PRD D6 ⑦、D11）：
   - 编辑器控制器新增 `localImages()`，按文档顺序列出还没上传的本地图片的文件名，按文件名去重、不分大小写。算本地图片的有两种：一是 `image` 节点，`documentImport.needsUpload` 判断为本地路径，且不是 `blob:` 地址（`needsUpload` 改为导出，和导入共用）；二是嵌入图片的 `![[x.png]]`。
   - 文档页编辑态有本地图片时，顶部显示横幅："N 张图片还没上传：文件名…"，带"选择图片文件"按钮（可多选）。选中的文件按文件名对上图片（不分大小写，不看目录），对上的逐个串行上传。
   - 上传完调用 `fillImages(urls)`，在一个事务里替换：`image` 节点只改地址，保留说明；`![[x.png]]` 换成标准图片节点，说明为文件名。替换算一次修改，撤销一次就能恢复。
   - 对不上的文件不上传，提示有几个对不上。上传期间点"完成"，提示等上传完成。
   - 导入时没有选择的图片，不再单独提示"没有选择这个文件"，统一由这个横幅列出；上传失败的图片在横幅里附上原因。
   - 外链图片仍然不下载，也不列出。

顺手修正两处界面：首页"新建分类"按钮放在标题外面，标题的可访问名称不再带按钮文字；横幅按钮文字不换行，否则窄窗口打开源码面板时会一字一行。

验证：在隔离的临时库里走查（后端 8001、前端 5174，不占作者的 8000 / 5173）。

- 新建分类：首页和目录的"新建分类"、已有名称的提示都正常，新分类的第一篇笔记保存后出现在目录里。
- 移到新分类："移动到…"把带子笔记的笔记移到新分类，子笔记一起移动；输入当前所在分类时显示"已经在这里"，"移动"不能点。
- 补上本地图片：
  - 测试笔记里有 `./img/arch.png`、`img/ARCH.png`、`![[screen.png]]`、一张外链图片、`C:\…\photo.jpg`。横幅列出 arch.png、screen.png、photo.jpg 三张，外链图片不在其中。
  - 选择 arch.png、Screen.PNG 和一个无关文件后，三处引用被替换，提示有一个文件对不上；自动保存把结果写进了数据库。
  - 撤销一次全部恢复，重做后再次替换。
- `npm run test`（34 个）、`npm run build` 通过。后端没有改动。
