/**
 * 资料库编辑器（spec-library-editor 3.4、3.5）：在 Milkdown（ProseMirror + remark）上装好节点、插件、代码块与表格组件，
 * 对 Vue 只暴露一个控制器 MarkdownEditor。Vue 组件不直接操作 ProseMirror 的状态，类似 Java 里用一个 Facade 包住底层 API。
 *
 * ProseMirror 的基本运行方式：状态（EditorState）不可变，每次修改先构造事务（Transaction），
 * view.dispatch(tr) 得到新状态并重画 DOM。下面的命令都是"读当前状态 → 建事务 → dispatch"。
 */
import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from '@milkdown/kit/core'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { history } from '@milkdown/kit/plugin/history'
import { trailing } from '@milkdown/kit/plugin/trailing'
import { codeBlockComponent, codeBlockConfig } from '@milkdown/kit/component/code-block'
import { tableBlock, tableBlockConfig, type RenderType } from '@milkdown/kit/component/table-block'
import { htmlSchema, imageSchema, insertHrCommand } from '@milkdown/kit/preset/commonmark'
import { insertTableCommand } from '@milkdown/kit/preset/gfm'
import { $view, callCommand, getMarkdown } from '@milkdown/kit/utils'
import { Fragment, Slice, type MarkType, type Node as ProseNode, type NodeType, type ResolvedPos } from '@milkdown/kit/prose/model'
import { Selection, TextSelection, type Command, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { exitCode, lift, setBlockType, toggleMark, wrapIn } from '@milkdown/kit/prose/commands'
import { liftListItem } from '@milkdown/kit/prose/schema-list'
import { redo, redoDepth, undo, undoDepth } from '@milkdown/kit/prose/history'
import { basicSetup } from 'codemirror'
import { keymap as cmKeymap, type EditorView as CodeMirrorView } from '@codemirror/view'
import { Prec } from '@codemirror/state'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { classHighlighter } from '@lezer/highlight'
import { fileNameOf, needsUpload } from '../documentImport'
import { isImageName } from '../documentMarkdown'
import { configureMarkdown, markdownPlugins, wikiNode } from './markdown'
import {
  chineseQuoteRule, codeBlockEnter, countUploading, finishUpload, looksLikeMarkdown, lowercaseCodeLanguage,
  pasteImageFilter, placeholder, triggerPlugin, uploads, wikiAutoConvert, type Trigger,
} from './plugins'
import { imageView, rawView, refreshWikiViews, wikiParts, wikiView, type Rect, type ViewHooks } from './views'
import './editor.css'

export type { Trigger } from './plugins'
export type { Rect } from './views'
export { normalizeUrl } from './plugins'
export { wikiParts } from './views'

/** 与后端 IMAGE_TYPES、IMAGE_MAX_BYTES 一致（旧 D21）。 */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const IMAGE_MAX_BYTES = 5 * 1024 * 1024

export type BlockKind = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'ul' | 'ol' | 'quote' | 'code' | 'table'
export type MarkKind = 'strong' | 'emphasis' | 'strike' | 'code'

/** 工具栏和选区工具栏用的当前格式。 */
export type ActiveState = {
  block: BlockKind
  strong: boolean
  emphasis: boolean
  strike: boolean
  code: boolean
  link: boolean
  canUndo: boolean
  canRedo: boolean
  /** 选中了文字（不在代码块里）时选区的位置，没有时为 null */
  selection: Rect | null
}

export type LinkInfo = { href: string; from: number; to: number; text: string }
export type BlockInfo = { pos: number; type: string; empty: boolean; atomic: boolean; rect: Rect; lineHeight: number }

export type EditorHooks = ViewHooks & {
  /** 文档内容变了（每次修改都会调用，保存由调用方节流） */
  onChange: () => void
  onActive: (state: ActiveState) => void
  /** 插入菜单、互链选择的触发状态，null 表示关闭 */
  onTrigger: (trigger: Trigger | null) => void
  /** 浮层优先处理按键（↑↓、回车、Esc），处理了返回 true */
  onKey: (event: KeyboardEvent) => boolean
  /** Ctrl+K */
  onLinkShortcut: () => void
  onClickLink: (info: LinkInfo & { rect: Rect }) => void
  /** 刚刚把一段纯文本按 Markdown 转换了格式，可以提示"改为纯文本" */
  onMarkdownPaste: (text: string) => void
  onNotice: (message: string) => void
  uploadImage: (file: File) => Promise<string>
}

export type MarkdownEditor = {
  getMarkdown: () => string
  active: () => ActiveState
  focus: () => void
  setBlock: (kind: BlockKind) => void
  toggleMark: (kind: MarkKind) => void
  undo: () => void
  redo: () => void
  insertTable: () => void
  insertHr: () => void
  /** 在光标处输入 [[，打开互链选择 */
  startWikiLink: () => void
  insertImages: (files: File[]) => Promise<void>
  hasPendingUploads: () => boolean
  /** 正文里还没上传的本地图片（![说明](相对路径)、![[图.png]]）的文件名，按出现顺序去重 */
  localImages: () => string[]
  /** 把这些文件名（小写）的本地图片换成已上传的地址，一次撤销就能还原；返回替换了几处 */
  fillImages: (urls: Map<string, string>) => number
  /** 光标或选区所在的链接，没有时为 null */
  linkAtSelection: () => LinkInfo | null
  selectionText: () => { from: number; to: number; text: string }
  setLink: (from: number, to: number, href: string, text?: string) => void
  removeLink: (from: number, to: number) => void
  deleteRange: (from: number, to: number) => void
  insertWiki: (from: number, to: number, value: string, embed: boolean) => void
  /** 改互链的目标；null 表示移除链接、留下显示文字 */
  updateWiki: (pos: number, value: string | null) => void
  updateRaw: (pos: number, value: string) => void
  /** 把纯文本按原样插入（撤销刚才按 Markdown 转换的粘贴后调用） */
  pastePlain: (text: string) => void
  blockAt: (y: number) => BlockInfo | null
  /** 光标放进这个顶层块，后续 setBlock 作用于它 */
  selectBlock: (pos: number) => void
  deleteBlock: (pos: number) => void
  /** 在这个顶层块后面插入空段落（它本身是空段落时直接用它）并输入 /，打开插入菜单 */
  slashAfter: (pos: number) => void
  headings: () => { level: number; text: string }[]
  headingElement: (index: number) => HTMLElement | null
  /** 光标放到第 index 个标题开头（null 为正文开头），返回它的元素用于滚动 */
  placeCursor: (index: number | null) => HTMLElement | null
  dismissTrigger: (from: number) => void
  /** 文档位置在屏幕上的坐标（浮层定位） */
  rectAt: (pos: number) => Rect
  refreshWiki: () => void
  destroy: () => Promise<void>
}

// ---------- 表格与代码块组件的图标、文字 ----------

const svg = (d: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`
const TRASH = 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3'
const TABLE_BUTTONS: Record<RenderType, string> = {
  add_row: svg('M12 5v14M5 12h14'),
  add_col: svg('M12 5v14M5 12h14'),
  delete_row: svg(TRASH),
  delete_col: svg(TRASH),
  align_col_left: svg('M4 6h16M4 10h10M4 14h16M4 18h10'),
  align_col_center: svg('M4 6h16M7 10h10M4 14h16M7 18h10'),
  align_col_right: svg('M4 6h16M10 10h10M4 14h16M10 18h10'),
  col_drag_handle: svg('M8 9h.01M12 9h.01M16 9h.01M8 15h.01M12 15h.01M16 15h.01'),
  row_drag_handle: svg('M9 8v.01M15 8v.01M9 12v.01M15 12v.01M9 16v.01M15 16v.01'),
}
const CODE_ICONS = {
  expand: svg('m6 9 6 6 6-6'),
  copy: svg('M9 9h11v11H9zM5 15H4V4h11v1'),
  search: svg('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4'),
  clear: svg('m18 6-12 12M6 6l12 12'),
}

/**
 * 代码块末尾连按两次回车移出（PRD 5.5）：最后一行是空行时再按回车，删掉这个空行，光标移到代码块下方的新段落。
 * 代码块内部是 CodeMirror，按键先经过它的 keymap；Prec.highest 让这条规则排在默认的"回车换行"之前。
 */
function exitOnDoubleEnter(getView: () => EditorView) {
  return Prec.highest(cmKeymap.of([{
    key: 'Enter',
    run: cm => {
      const { main } = cm.state.selection
      const { doc } = cm.state
      if (!main.empty || main.head !== doc.length) return false
      const line = doc.lineAt(main.head)
      if (line.length || line.number < 2) return false
      // CodeMirror 的修改会同步回 ProseMirror（组件的 forwardUpdate），之后再用 ProseMirror 的 exitCode 移出。
      cm.dispatch({ changes: { from: line.from - 1, to: line.to } })
      const view = getView()
      if (!exitCode(view.state, view.dispatch)) return false
      view.focus()
      return true
    },
  }]))
}

/**
 * 正文开头是代码块、表格、列表、引用时，它前面没有能放光标的位置，就没法在最前面写字。
 * 光标在正文第一个文本块的第一行按 ↑（或在开头按 ←）时，在最前面插入一个空段落并把光标移过去（类似 Typora）。
 * 返回 false 表示不需要插入（前面还有能放光标的文本块，或第一块本来就是段落、标题），按键照常处理。
 */
function insertLeadingParagraph(view: EditorView): boolean {
  const { state } = view
  const { $from, empty } = state.selection
  const first = state.doc.firstChild
  const paragraph = state.schema.nodes.paragraph
  if (!empty || !first || !paragraph || !$from.parent.isTextblock || $from.depth < 1) return false
  if (first.type === paragraph || first.type.name === 'heading') return false
  // 当前文本块之前已经有能放光标的位置：交给默认的上移
  if (Selection.findFrom(state.doc.resolve($from.before()), -1, true)) return false
  const tr = state.tr.insert(0, paragraph.create())
  tr.setSelection(TextSelection.create(tr.doc, 1))
  view.dispatch(tr.scrollIntoView())
  view.focus()
  return true
}

/** 代码块里由 CodeMirror 处理按键：光标在第一行按 ↑、在最开头按 ← 时，尝试在正文最前面插入段落。 */
function leadingParagraphFromCode(getView: () => EditorView) {
  const run = (atEdge: (cm: CodeMirrorView) => boolean) => (cm: CodeMirrorView) => {
    const { main } = cm.state.selection
    if (!main.empty || !atEdge(cm)) return false
    return insertLeadingParagraph(getView())
  }
  return Prec.highest(cmKeymap.of([
    { key: 'ArrowUp', run: run(cm => cm.state.doc.lineAt(cm.state.selection.main.head).number === 1) },
    { key: 'ArrowLeft', run: run(cm => cm.state.selection.main.head === 0) },
  ]))
}

// ---------- 当前格式 ----------

function blockKind(state: EditorState): BlockKind {
  const { $from } = state.selection
  const parent = $from.parent
  if (parent.type.name === 'code_block') return 'code'
  if (parent.type.name === 'heading') return `h${Math.min(6, Math.max(1, Number(parent.attrs.level)))}` as BlockKind
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name
    if (name === 'bullet_list') return 'ul'
    if (name === 'ordered_list') return 'ol'
    if (name === 'blockquote') return 'quote'
    if (name === 'table') return 'table'
  }
  return 'p'
}

function markActive(state: EditorState, type: MarkType | undefined): boolean {
  if (!type) return false
  const { from, to, empty, $from } = state.selection
  if (empty) return Boolean(type.isInSet(state.storedMarks || $from.marks()))
  return state.doc.rangeHasMark(from, to, type)
}

/** pos 所在文字上的链接：向两边扩展到同一个链接的边界。 */
function linkAround(state: EditorState, pos: number): LinkInfo | null {
  const type = state.schema.marks.link
  if (!type) return null
  const $pos = state.doc.resolve(pos)
  const parent = $pos.parent
  if (!parent.isTextblock) return null
  const start = $pos.start()
  // 先找到包含 pos 的子节点（光标在链接末尾时取前一个）。
  let index = -1
  let offset = 0
  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i)
    const childStart = start + offset
    const childEnd = childStart + child.nodeSize
    if (pos >= childStart && pos <= childEnd && type.isInSet(child.marks)) { index = i; break }
    offset += child.nodeSize
  }
  if (index < 0) return null
  const mark = type.isInSet(parent.child(index).marks)!
  let first = index
  let last = index
  while (first > 0 && mark.isInSet(parent.child(first - 1).marks)) first--
  while (last < parent.childCount - 1 && mark.isInSet(parent.child(last + 1).marks)) last++
  let from = start
  for (let i = 0; i < first; i++) from += parent.child(i).nodeSize
  let to = from
  for (let i = first; i <= last; i++) to += parent.child(i).nodeSize
  return { href: String(mark.attrs.href ?? ''), from, to, text: state.doc.textBetween(from, to) }
}

/** 插入新块（图片段落）的位置：当前文本块之后；在表格里时放到表格之后。 */
function blockInsertPoint($from: ResolvedPos): number {
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === 'table') return $from.after(depth)
  }
  return $from.depth > 0 ? $from.after($from.depth) : $from.pos
}

const inTable = ($pos: ResolvedPos) => {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'table') return true
  return false
}

// ---------- 创建 ----------

export async function createMarkdownEditor(root: HTMLElement, markdown: string, hooks: EditorHooks): Promise<MarkdownEditor> {
  let view: EditorView | null = null
  let destroyed = false
  const blobs: string[] = []
  const getView = () => view!
  // 关掉浏览器拼写检查：笔记里的英文多是代码、命令和标识符，满屏红色波浪线（与标题输入框一致）。
  // spellcheck 属性会被子元素继承，设在根元素上就覆盖了整个编辑区。
  root.spellcheck = false

  const computeActive = (state: EditorState): ActiveState => {
    const marks = state.schema.marks
    const { selection } = state
    const block = blockKind(state)
    let rect: Rect | null = null
    if (view && !selection.empty && block !== 'code' && state.doc.textBetween(selection.from, selection.to, ' ').trim()) {
      const start = view.coordsAtPos(selection.from)
      const end = view.coordsAtPos(selection.to)
      rect = { left: Math.min(start.left, end.left), right: Math.max(start.right, end.right), top: Math.min(start.top, end.top), bottom: Math.max(start.bottom, end.bottom) }
      // 跨行选区：水平方向用编辑区的宽度居中，避免浮层落在行尾
      if (end.top > start.bottom - 2) {
        const box = view.dom.getBoundingClientRect()
        rect = { ...rect, left: box.left, right: box.right }
      }
    }
    return {
      block,
      strong: markActive(state, marks.strong),
      emphasis: markActive(state, marks.emphasis),
      strike: markActive(state, marks.strike_through),
      code: markActive(state, marks.inlineCode),
      link: markActive(state, marks.link),
      canUndo: undoDepth(state) > 0,
      canRedo: redoDepth(state) > 0,
      selection: rect,
    }
  }

  const triggers = triggerPlugin(trigger => hooks.onTrigger(trigger), (current, prev) => {
    if (prev.doc !== current.state.doc) hooks.onChange()
    hooks.onActive(computeActive(current.state))
  })

  const editor = await Editor.make()
    .config(ctx => {
      ctx.set(rootCtx, root)
      ctx.set(defaultValueCtx, markdown)
      configureMarkdown(ctx)
      ctx.update(tableBlockConfig.key, prev => ({ ...prev, renderButton: (type: RenderType) => TABLE_BUTTONS[type] }))
      ctx.update(codeBlockConfig.key, prev => ({
        ...prev,
        extensions: [
          exitOnDoubleEnter(getView),
          leadingParagraphFromCode(getView),
          cmKeymap.of(defaultKeymap.concat(indentWithTab)),
          basicSetup,
          // 与阅读态共用 tok-* 类名（spec 3.7），颜色写在 editor.css
          syntaxHighlighting(classHighlighter),
        ],
        languages,
        expandIcon: CODE_ICONS.expand,
        searchIcon: CODE_ICONS.search,
        clearSearchIcon: CODE_ICONS.clear,
        copyIcon: CODE_ICONS.copy,
        copyText: '复制',
        searchPlaceholder: '搜索语言',
        noResultText: '没有匹配的语言',
        renderLanguage: (language: string) => language || '纯文本',
        onCopy: () => hooks.onNotice('已复制代码。'),
      }))
    })
    .use(markdownPlugins)
    .use([tableBlock, codeBlockComponent, trailing, history, clipboard].flat())
    .use([wikiAutoConvert, triggers.plugin, chineseQuoteRule, lowercaseCodeLanguage, placeholder, uploads].flat())
    .use(pasteImageFilter(() => hooks.onNotice('网页里的图片没有一起粘贴：请先把图片保存下来，再粘贴或拖进来。')))
    .use([
      $view(wikiNode, () => wikiView(hooks)),
      $view(htmlSchema.node, () => rawView(hooks)),
      $view(imageSchema.node, () => imageView()),
    ])
    .create()

  view = editor.ctx.get(editorViewCtx)
  const pm = view
  const run = (command: Command) => command(pm.state, pm.dispatch, pm)
  const nodes = () => pm.state.schema.nodes as Record<string, NodeType>

  // ---------- 块格式 ----------

  /** 光标所在的最内层列表 / 引用，以及它的深度。 */
  function ancestor(names: string[]): { node: ProseNode; depth: number } | null {
    const { $from } = pm.state.selection
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth)
      if (names.includes(node.type.name)) return { node, depth }
    }
    return null
  }

  function toParagraph() {
    const { parent } = pm.state.selection.$from
    if (parent.type.name !== 'paragraph') run(setBlockType(nodes().paragraph!))
  }

  function setBlock(kind: BlockKind) {
    const types = nodes()
    const current = blockKind(pm.state)
    switch (kind) {
      case 'p': {
        toParagraph()
        // 移出列表和引用，最多 10 层
        for (let i = 0; i < 10 && ancestor(['bullet_list', 'ordered_list']); i++) if (!run(liftListItem(types.list_item!))) break
        for (let i = 0; i < 10 && ancestor(['blockquote']); i++) if (!run(lift)) break
        break
      }
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        if (current === kind) run(setBlockType(types.paragraph!))
        else run(setBlockType(types.heading!, { level: Number(kind.slice(1)) }))
        break
      }
      case 'ul': case 'ol': {
        const target = kind === 'ul' ? types.bullet_list! : types.ordered_list!
        const list = ancestor(['bullet_list', 'ordered_list'])
        if (list && list.node.type === target) { run(liftListItem(types.list_item!)); break }
        if (list) {
          const pos = pm.state.selection.$from.before(list.depth)
          pm.dispatch(pm.state.tr.setNodeMarkup(pos, target))
          break
        }
        toParagraph()
        run(wrapIn(target))
        break
      }
      case 'quote': {
        if (ancestor(['blockquote'])) run(lift)
        else { if (current === 'code') toParagraph(); run(wrapIn(types.blockquote!)) }
        break
      }
      case 'code': {
        if (current === 'code') run(setBlockType(types.paragraph!))
        else run(setBlockType(types.code_block!, { language: '' }))
        break
      }
      case 'table': insertTable(); return
    }
    pm.focus()
  }

  function toggleMarkKind(kind: MarkKind) {
    const marks = pm.state.schema.marks
    const type = { strong: marks.strong, emphasis: marks.emphasis, strike: marks.strike_through, code: marks.inlineCode }[kind]
    if (type) run(toggleMark(type))
    pm.focus()
  }

  function insertTable() {
    editor.action(callCommand(insertTableCommand.key, { row: 3, col: 3 }))
    pm.focus()
  }

  // ---------- 图片 ----------

  async function insertImages(files: File[]) {
    const accepted: { file: File; blob: string }[] = []
    for (const file of files) {
      if (!IMAGE_TYPES.includes(file.type)) { hooks.onNotice('只支持 PNG、JPEG、GIF、WebP 图片。'); continue }
      if (file.size > IMAGE_MAX_BYTES) { hooks.onNotice(`「${file.name}」超过 5 MB，无法上传。`); continue }
      const blob = URL.createObjectURL(file)
      blobs.push(blob)
      accepted.push({ file, blob })
    }
    if (!accepted.length || destroyed) return
    const { image, paragraph } = nodes()
    const blocks = accepted.map(({ blob }) => paragraph!.create(null, image!.create({ src: blob, alt: '' })))
    const tr = pm.state.tr
    const { $from } = tr.selection
    let start: number
    if ($from.parent.type === paragraph && !$from.parent.content.size && !inTable($from) && $from.depth > 0) {
      start = $from.before()
      tr.replaceWith(start, $from.after(), blocks)
    } else {
      start = blockInsertPoint($from)
      tr.insert(start, blocks)
    }
    const end = start + blocks.reduce((size, block) => size + block.nodeSize, 0)
    tr.setSelection(TextSelection.create(tr.doc, end - 1))
    pm.dispatch(tr.scrollIntoView())
    pm.focus()
    // 串行上传：避免并发请求同时通过总量检查（与导入一致）
    for (const { file, blob } of accepted) {
      let url: string | null = null
      try { url = await hooks.uploadImage(file) } catch (error) {
        hooks.onNotice(`图片上传失败：${error instanceof Error ? error.message : '请稍后再试'}`)
      }
      if (destroyed) return
      finishUpload(pm, blob, url)
    }
  }

  // ---------- 补上本地图片：粘贴进来的 Markdown 引用了本机文件，用户选文件后按文件名替换 ----------

  function localImageName(node: ProseNode): string | null {
    if (node.type.name === 'image') {
      const src = String(node.attrs.src ?? '')
      return needsUpload(src) && !src.startsWith('blob:') ? fileNameOf(src) : null
    }
    if (node.type.name === 'wiki_link' && node.attrs.embed) {
      const target = String(node.attrs.value).split('|')[0]!.trim()
      return isImageName(target) ? fileNameOf(target) : null
    }
    return null
  }

  function localImages(): string[] {
    const names = new Map<string, string>()
    pm.state.doc.descendants(node => {
      const name = localImageName(node)
      if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
    })
    return [...names.values()]
  }

  /** 与导入的规则一致（旧 D23）：普通图片只换地址、说明不变；![[图.png]] 改成标准图片，说明用文件名。 */
  function fillImages(urls: Map<string, string>): number {
    const { image } = nodes()
    const tr = pm.state.tr
    pm.state.doc.descendants((node, pos) => {
      const name = localImageName(node)
      const url = name ? urls.get(name.toLowerCase()) : undefined
      if (!url) return
      const at = tr.mapping.map(pos)
      if (node.type.name === 'image') tr.setNodeMarkup(at, undefined, { ...node.attrs, src: url })
      else tr.replaceWith(at, at + node.nodeSize, image!.create({ src: url, alt: name }))
    })
    if (tr.docChanged) pm.dispatch(tr)
    return tr.steps.length
  }

  // ---------- 输入事件：按键、粘贴、拖放、点击 ----------

  pm.setProps({
    handleKeyDown(current, event) {
      // 输入法组字过程中的回车、方向键属于输入法（0.3 第 1 项）
      if (event.isComposing || event.keyCode === 229) return false
      if (hooks.onKey(event)) return true
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (mod && event.shiftKey && !event.altKey && key === 'x') { toggleMarkKind('strike'); return true }
      if (mod && !event.shiftKey && !event.altKey && key === 'k') { hooks.onLinkShortcut(); return true }
      const plain = !mod && !event.shiftKey && !event.altKey
      if (plain && event.key === 'ArrowUp' && current.endOfTextblock('up') && insertLeadingParagraph(current)) return true
      if (plain && event.key === 'ArrowLeft' && current.state.selection.$from.parentOffset === 0 && insertLeadingParagraph(current)) return true
      return codeBlockEnter(current, event)
    },
    handlePaste(current, event) {
      const data = event.clipboardData
      if (!data) return false
      const images = Array.from(data.files).filter(file => file.type.startsWith('image/'))
      if (images.length) { void insertImages(images); return true }
      const { selection } = current.state
      if (selection.$from.parent.type.spec.code) return false
      const text = data.getData('text/plain')
      const html = data.getData('text/html')
      // 选中文字后粘贴单个网址：变成链接
      const url = text.trim()
      if (!selection.empty && selection.$from.sameParent(selection.$to) && /^(https?:\/\/|mailto:)\S+$/i.test(url)) {
        setLink(selection.from, selection.to, url)
        return true
      }
      // 纯文本 Markdown 交给 clipboard 插件解析，解析后提示可以改为纯文本（D6）
      if (!html && text && looksLikeMarkdown(text)) setTimeout(() => hooks.onMarkdownPaste(text))
      return false
    },
    handleDrop(current, event, _slice, moved) {
      if (moved) return false
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.length) return false
      const target = current.posAtCoords({ left: event.clientX, top: event.clientY })
      if (target) current.dispatch(current.state.tr.setSelection(TextSelection.near(current.state.doc.resolve(target.pos))))
      void insertImages(files)
      return true
    },
    handleClick(current, pos) {
      const link = linkAround(current.state, pos)
      if (!link) return false
      const start = current.coordsAtPos(link.from)
      const end = current.coordsAtPos(link.to)
      hooks.onClickLink({ ...link, rect: { left: start.left, right: end.right, top: start.top, bottom: end.bottom } })
      return false
    },
  })

  // ---------- 链接与互链 ----------

  function setLink(from: number, to: number, href: string, text?: string) {
    const type = pm.state.schema.marks.link
    if (!type) return
    const tr = pm.state.tr
    let end = to
    if (text && from === to) { tr.insertText(text, from); end = from + text.length }
    if (end > from) tr.removeMark(from, end, type).addMark(from, end, type.create({ href }))
    tr.setSelection(TextSelection.create(tr.doc, end))
    pm.dispatch(tr.scrollIntoView())
    pm.focus()
  }

  function insertWiki(from: number, to: number, value: string, embed: boolean) {
    const node = wikiNode.type(editor.ctx).create({ value, embed })
    const tr = pm.state.tr.replaceWith(from, to, node)
    tr.setSelection(TextSelection.create(tr.doc, from + node.nodeSize))
    pm.dispatch(tr.scrollIntoView())
    pm.focus()
  }

  function updateWiki(pos: number, value: string | null) {
    const node = pm.state.doc.nodeAt(pos)
    if (!node || node.type.name !== 'wiki_link') return
    const tr = pm.state.tr
    if (value === null) {
      const text = wikiParts(String(node.attrs.value)).text
      if (text) tr.replaceWith(pos, pos + node.nodeSize, pm.state.schema.text(text))
      else tr.delete(pos, pos + node.nodeSize)
    } else {
      tr.setNodeAttribute(pos, 'value', value)
    }
    pm.dispatch(tr)
    pm.focus()
  }

  function updateRaw(pos: number, value: string) {
    const node = pm.state.doc.nodeAt(pos)
    if (!node || node.type.name !== 'html') return
    const tr = value.trim() ? pm.state.tr.setNodeAttribute(pos, 'value', value) : pm.state.tr.delete(pos, pos + node.nodeSize)
    pm.dispatch(tr)
    pm.focus()
  }

  function pastePlain(text: string) {
    const { paragraph, hardbreak } = nodes()
    const schema = pm.state.schema
    const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/).map(block => {
      const parts: ProseNode[] = []
      block.split('\n').forEach((line, index) => {
        if (index > 0 && hardbreak) parts.push(hardbreak.create())
        if (line) parts.push(schema.text(line))
      })
      return paragraph!.create(null, parts)
    })
    pm.dispatch(pm.state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1)).scrollIntoView())
    pm.focus()
  }

  // ---------- 块手柄 ----------

  function topLevel(pos: number): ProseNode | null {
    const node = pm.state.doc.nodeAt(pos)
    return node && pm.state.doc.resolve(pos).depth === 0 ? node : null
  }

  function blockAt(y: number): BlockInfo | null {
    let found: BlockInfo | null = null
    pm.state.doc.forEach((node, offset) => {
      if (found) return
      const dom = pm.nodeDOM(offset)
      if (!(dom instanceof HTMLElement)) return
      const rect = dom.getBoundingClientRect()
      if (y < rect.top - 4 || y > rect.bottom + 4) return
      // 第一行的行高：手柄与第一行垂直居中
      const first = (node.type.name === 'bullet_list' || node.type.name === 'ordered_list' || node.type.name === 'blockquote') ? dom.firstElementChild ?? dom : dom
      const lineHeight = parseFloat(getComputedStyle(first).lineHeight) || 28
      found = {
        pos: offset, type: node.type.name, empty: node.type.name === 'paragraph' && !node.content.size,
        atomic: node.type.name === 'table' || node.type.name === 'hr',
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }, lineHeight,
      }
    })
    return found
  }

  function selectBlock(pos: number) {
    if (!topLevel(pos)) return
    pm.dispatch(pm.state.tr.setSelection(TextSelection.near(pm.state.doc.resolve(pos + 1))))
    pm.focus()
  }

  function deleteBlock(pos: number) {
    const node = topLevel(pos)
    if (!node) return
    pm.dispatch(pm.state.tr.delete(pos, pos + node.nodeSize).scrollIntoView())
    pm.focus()
  }

  function slashAfter(pos: number) {
    const node = topLevel(pos)
    if (!node) return
    const tr = pm.state.tr
    let cursor: number
    if (node.type.name === 'paragraph' && !node.content.size) cursor = pos + 1
    else {
      tr.insert(pos + node.nodeSize, nodes().paragraph!.create())
      cursor = pos + node.nodeSize + 1
    }
    tr.setSelection(TextSelection.create(tr.doc, cursor)).insertText('/')
    pm.focus()
    pm.dispatch(tr.scrollIntoView())
  }

  // ---------- 标题与光标 ----------

  /** 顶层标题，与阅读态 scanHeadings 的小节一一对应（引用、列表里的标题不算小节）。 */
  function headingPositions(): { pos: number; node: ProseNode }[] {
    const list: { pos: number; node: ProseNode }[] = []
    pm.state.doc.forEach((node, pos) => { if (node.type.name === 'heading') list.push({ pos, node }) })
    return list
  }

  function headingElement(index: number): HTMLElement | null {
    const heading = headingPositions()[index]
    const dom = heading ? pm.nodeDOM(heading.pos) : null
    return dom instanceof HTMLElement ? dom : null
  }

  function placeCursor(index: number | null): HTMLElement | null {
    const heading = index === null ? undefined : headingPositions()[index]
    const pos = heading ? heading.pos + 1 : 0
    pm.dispatch(pm.state.tr.setSelection(TextSelection.near(pm.state.doc.resolve(pos))))
    pm.focus()
    return heading ? headingElement(index!) : null
  }

  hooks.onActive(computeActive(pm.state))

  return {
    getMarkdown: () => editor.action(getMarkdown()),
    active: () => computeActive(pm.state),
    focus: () => pm.focus(),
    setBlock,
    toggleMark: toggleMarkKind,
    undo: () => { run(undo); pm.focus() },
    redo: () => { run(redo); pm.focus() },
    insertTable,
    insertHr: () => { editor.action(callCommand(insertHrCommand.key)); pm.focus() },
    startWikiLink: () => { pm.focus(); pm.dispatch(pm.state.tr.insertText('[[')) },
    insertImages,
    hasPendingUploads: () => countUploading(pm.state.doc) > 0,
    localImages,
    fillImages,
    linkAtSelection: () => linkAround(pm.state, pm.state.selection.from) ?? (pm.state.selection.empty ? null : linkAround(pm.state, pm.state.selection.to)),
    selectionText: () => {
      const { from, to } = pm.state.selection
      return { from, to, text: pm.state.doc.textBetween(from, to, ' ') }
    },
    setLink,
    removeLink: (from, to) => {
      const type = pm.state.schema.marks.link
      if (type) pm.dispatch(pm.state.tr.removeMark(from, to, type))
      pm.focus()
    },
    deleteRange: (from, to) => { pm.dispatch(pm.state.tr.delete(from, to)); pm.focus() },
    insertWiki,
    updateWiki,
    updateRaw,
    pastePlain,
    blockAt,
    selectBlock,
    deleteBlock,
    slashAfter,
    headings: () => headingPositions().map(({ node }) => ({ level: Number(node.attrs.level), text: node.textContent })),
    headingElement,
    placeCursor,
    dismissTrigger: from => triggers.control.dismiss(from),
    rectAt: pos => {
      const coords = pm.coordsAtPos(Math.max(0, Math.min(pos, pm.state.doc.content.size)))
      return { left: coords.left, right: coords.right, top: coords.top, bottom: coords.bottom }
    },
    refreshWiki: refreshWikiViews,
    destroy: async () => {
      destroyed = true
      await editor.destroy()
      for (const blob of blobs) URL.revokeObjectURL(blob)
    },
  }
}
