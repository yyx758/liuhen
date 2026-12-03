/**
 * 编辑器的 ProseMirror 插件（spec-library-editor 3.5、0.3 第 4、10 项）。
 * appendTransaction：每次状态变化后有机会再追加一个事务（类似 JPA 的 @PreUpdate，在提交前补改）；
 * view.update：每次视图更新后回调，用来把触发状态告诉 Vue 去画浮层。
 */
import type { Node as ProseNode, Slice } from '@milkdown/kit/prose/model'
import { Fragment, Slice as ProseSlice } from '@milkdown/kit/prose/model'
import { AttrStep } from '@milkdown/kit/prose/transform'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { wrappingInputRule } from '@milkdown/kit/prose/inputrules'
import { blockquoteSchema } from '@milkdown/kit/preset/commonmark'
import { $inputRule, $prose } from '@milkdown/kit/utils'
import { wikiNode } from './markdown'
import type { Rect } from './views'

// ---------- 互链自动转换 ----------

/** 正文里完整的 [[…]] / 【【…】】（中文输入法）。 */
const WIKI_TEXT = /(!?)(?:\[\[|【【)([^[\]【】\n]+?)(?:\]\]|】】)/g

/** 本次变化涉及的文本块起点：改动的范围、新旧光标所在的块。只扫这些块，不扫整篇。 */
function touchedBlocks(transactions: readonly Transaction[], oldState: EditorState, state: EditorState): number[] {
  const positions: number[] = [state.selection.from]
  let oldCursor = oldState.selection.from
  for (const tr of transactions) {
    oldCursor = tr.mapping.map(oldCursor)
    for (const map of tr.mapping.maps) {
      map.forEach((_oldStart, _oldEnd, newStart, newEnd) => { positions.push(newStart, newEnd) })
    }
  }
  positions.push(oldCursor)
  const starts = new Set<number>()
  for (const position of positions) {
    if (position < 0 || position > state.doc.content.size) continue
    const $pos = state.doc.resolve(position)
    if ($pos.parent.isTextblock && !$pos.parent.type.spec.code) starts.add($pos.start())
  }
  return [...starts]
}

/**
 * 互链只在"敲下 ]] 那一下"转换不够：先敲 [[]] 再回到中间补写、粘贴进来的文字都不会转换，
 * 保存时会被转义成 \[\[…]]，后端认不出。所以正文里出现完整的 [[…]] 就转成互链节点；光标还在括号里时先不转。
 */
export const wikiAutoConvert = $prose(ctx => new Plugin({
  key: new PluginKey('wikiAutoConvert'),
  appendTransaction(transactions, oldState, state) {
    if (!transactions.some(tr => tr.docChanged || tr.selectionSet)) return null
    const cursor = state.selection.empty ? state.selection.from : -1
    const hits: { from: number; to: number; value: string; embed: boolean }[] = []
    for (const start of touchedBlocks(transactions, oldState, state)) {
      const block = state.doc.resolve(start).parent
      block.forEach((child, offset) => {
        if (!child.isText || child.marks.some(mark => mark.type.name === 'inlineCode' || mark.type.name === 'link')) return
        for (const match of child.text!.matchAll(WIKI_TEXT)) {
          const from = start + offset + match.index
          const to = from + match[0].length
          if (cursor > from && cursor < to) continue
          hits.push({ from, to, value: match[2]!.trim(), embed: match[1] === '!' })
        }
      })
    }
    if (!hits.length) return null
    const type = wikiNode.type(ctx)
    const tr = state.tr
    for (const hit of hits.sort((a, b) => b.from - a.from)) {
      if (hit.value) tr.replaceWith(hit.from, hit.to, type.create({ value: hit.value, embed: hit.embed }))
    }
    return tr.docChanged ? tr : null
  },
}))

// ---------- 触发：插入菜单（/ 或 、）、互链选择（[[ 或 【【） ----------

export type Trigger = { kind: 'slash' | 'wiki'; from: number; to: number; query: string; embed: boolean; rect: Rect }

const SLASH_TRIGGER = /(?:^|\s)([/、])([^\s/、]{0,12})$/
const WIKI_TRIGGER = /(!?)(?:\[\[|【【)([^[\]【】\n]{0,30})$/

function findTrigger(view: EditorView, dismissed: number): Trigger | null {
  const { selection } = view.state
  if (!selection.empty || !view.hasFocus()) return null
  const $from = selection.$from
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 40), $from.parentOffset, undefined, '￼')
  const wiki = WIKI_TRIGGER.exec(before)
  const slash = wiki ? null : SLASH_TRIGGER.exec(before)
  const match = wiki ?? slash
  if (!match) return null
  const length = wiki ? match[0].length : match[1]!.length + match[2]!.length
  const from = $from.pos - length
  if (from === dismissed) return null
  const coords = view.coordsAtPos(from)
  return {
    kind: wiki ? 'wiki' : 'slash', from, to: $from.pos, query: match[2]!.trim(), embed: Boolean(wiki && match[1]),
    rect: { left: coords.left, right: coords.right, top: coords.top, bottom: coords.bottom },
  }
}

export type TriggerControl = { dismiss: (from: number) => void }

/** 每次视图更新都重新判断光标前的文字，结果交给 onTrigger（null 表示关闭浮层）。 */
export function triggerPlugin(onTrigger: (trigger: Trigger | null) => void, onUpdate: (view: EditorView, prev: EditorState) => void): { plugin: ReturnType<typeof $prose>; control: TriggerControl } {
  let dismissed = -1
  let last = ''
  const control: TriggerControl = { dismiss: from => { dismissed = from; onTrigger(null); last = '' } }
  const plugin = $prose(() => new Plugin({
    key: new PluginKey('libraryTriggers'),
    view: () => ({
      update(view, prev) {
        // 光标离开了被 Esc 关掉的位置，就允许再次触发。
        if (dismissed >= 0 && view.state.selection.from <= dismissed) dismissed = -1
        const trigger = findTrigger(view, dismissed)
        const key = trigger ? `${trigger.kind}:${trigger.from}:${trigger.query}` : ''
        if (key !== last) { last = key; onTrigger(trigger) }
        onUpdate(view, prev)
      },
    }),
  }))
  return { plugin, control }
}

// ---------- 中文输入法：》加空格转引用 ----------

export const chineseQuoteRule = $inputRule(ctx => wrappingInputRule(/^\s*》\s$/, blockquoteSchema.type(ctx)))

// ---------- 代码块语言写回时统一小写（```java，0.3 第 10 项） ----------

export const lowercaseCodeLanguage = $prose(() => new Plugin({
  key: new PluginKey('lowercaseCodeLanguage'),
  appendTransaction(transactions, _old, state) {
    // 语言下拉通过 setNodeAttribute 改语言，只在出现属性修改时检查。
    if (!transactions.some(tr => tr.steps.some(step => step instanceof AttrStep))) return null
    const tr = state.tr
    state.doc.descendants((node, pos) => {
      if (node.type.name !== 'code_block') return true
      const language = String(node.attrs.language ?? '')
      if (language !== language.toLowerCase()) tr.setNodeAttribute(pos, 'language', language.toLowerCase())
      return false
    })
    return tr.docChanged ? tr : null
  },
}))

// ---------- 粘贴：去掉富文本里的外链图片（PRD D6④） ----------

/** 站内图片地址（上传接口返回的）和上传中的本地预览可以保留，其余图片不下载、不加载。 */
export const isOwnImage = (src: string) => src.startsWith('/documents/images/') || src.startsWith('blob:')

function stripImages(fragment: Fragment, removed: { count: number; blocks: number }): Fragment {
  const nodes: ProseNode[] = []
  fragment.forEach(node => {
    if (node.type.name === 'image' && !isOwnImage(String(node.attrs.src ?? ''))) { removed.count++; return }
    if (node.isLeaf) { nodes.push(node); return }
    const content = stripImages(node.content, removed)
    // 只有外链图片的段落整段去掉，免得留下空段落（保存成多余的空行）；去掉后内容不合法的容器（如空列表项）也去掉
    if ((node.content.size > 0 && content.size === 0) || !node.type.validContent(content)) { removed.blocks++; return }
    nodes.push(node.copy(content))
  })
  return Fragment.from(nodes)
}

export function pasteImageFilter(onRemoved: () => void) {
  return $prose(() => new Plugin({
    key: new PluginKey('pasteImageFilter'),
    props: {
      transformPasted(slice: Slice) {
        const removed = { count: 0, blocks: 0 }
        const content = stripImages(slice.content, removed)
        if (!removed.count) return slice
        setTimeout(onRemoved)
        if (!content.size) return ProseSlice.empty
        // 去掉了整段后，原来的开放深度可能对不上新的首尾节点，按 ProseMirror 解析剪贴板的做法重新取最大开放
        return removed.blocks ? ProseSlice.maxOpen(content) : new ProseSlice(content, slice.openStart, slice.openEnd)
      },
    },
  }))
}

// ---------- 代码块：```语言 或 ···语言（中文输入法）后回车创建（0.3 第 10 项） ----------

const FENCE = /^(?:```|···|~~~)([\w+#-]*)$/

export function codeBlockEnter(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
  const { state } = view
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== $from.parent.content.size) return false
  const match = FENCE.exec($from.parent.textContent)
  const type = state.schema.nodes.code_block
  if (!match || !type) return false
  const start = $from.before()
  const tr = state.tr.replaceWith(start, $from.after(), type.create({ language: (match[1] ?? '').toLowerCase() }))
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView())
  return true
}

// ---------- 空行提示（PRD 5.5） ----------

export const placeholder = $prose(() => new Plugin({
  key: new PluginKey('libraryPlaceholder'),
  props: {
    decorations(state) {
      const { doc, selection } = state
      const first = doc.firstChild
      if (doc.childCount === 1 && first?.type.name === 'paragraph' && !first.content.size) {
        return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: 'md-empty-doc', 'data-placeholder': '从这里开始写，输入 / 插入标题、列表、图片…' })])
      }
      const $from = selection.$from
      const parent = $from.parent
      if (!selection.empty || parent.type.name !== 'paragraph' || parent.content.size || $from.depth < 1) return null
      for (let depth = $from.depth - 1; depth > 0; depth--) if ($from.node(depth).type.spec.tableRole) return null
      return DecorationSet.create(doc, [Decoration.node($from.before(), $from.after(), { class: 'md-empty-line', 'data-placeholder': '输入 / 插入内容' })])
    },
  },
}))

// ---------- 图片上传：blob: 预览换成正式地址，失败时删除 ----------

type UploadResult = { blob: string; url: string | null }
export const uploadKey = new PluginKey<Map<string, string | null>>('imageUploads')

/**
 * 上传结果记在插件状态里，文档里出现对应的 blob: 图片就替换（撤销后再重做也能换掉）。
 * 替换不进撤销历史：用户按撤销时不会退回到"上传中"。
 */
export const uploads = $prose(() => new Plugin({
  key: uploadKey,
  state: {
    init: () => new Map<string, string | null>(),
    apply(tr, map) {
      const result = tr.getMeta(uploadKey) as UploadResult | undefined
      return result ? new Map(map).set(result.blob, result.url) : map
    },
  },
  appendTransaction(transactions, _old, state) {
    const results = uploadKey.getState(state)
    if (!results?.size || !transactions.some(tr => tr.docChanged || tr.getMeta(uploadKey))) return null
    const hits: { pos: number; size: number; url: string | null }[] = []
    state.doc.descendants((node, pos) => {
      const src = String(node.attrs.src ?? '')
      if (node.type.name === 'image' && results.has(src)) hits.push({ pos, size: node.nodeSize, url: results.get(src)! })
    })
    if (!hits.length) return null
    const tr = state.tr
    for (const hit of hits.reverse()) {
      if (hit.url) tr.setNodeAttribute(hit.pos, 'src', hit.url)
      else tr.delete(hit.pos, hit.pos + hit.size)
    }
    return tr.setMeta('addToHistory', false)
  },
}))

export function finishUpload(view: EditorView, blob: string, url: string | null) {
  view.dispatch(view.state.tr.setMeta(uploadKey, { blob, url } satisfies UploadResult).setMeta('addToHistory', false))
}

export function countUploading(doc: ProseNode): number {
  let count = 0
  doc.descendants(node => {
    if (node.type.name === 'image' && String(node.attrs.src ?? '').startsWith('blob:')) count++
  })
  return count
}

// ---------- 粘贴与链接 ----------

/** 纯文本看起来像 Markdown（标题、列表、引用、围栏、表格、加粗、链接、互链、行内代码）。 */
export function looksLikeMarkdown(text: string): boolean {
  return /^(#{1,6}\s|[-*+]\s|\d+\.\s|>\s?|```|~~~|\|.*\|)/m.test(text)
    || /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|\[\[[^\]\n]+\]\]|`[^`\n]+`/.test(text)
}

/** 链接地址只接受 http(s)、mailto 和站内地址；省略协议的网址补 https://（PRD 5.5）。不合格返回 null。 */
export function normalizeUrl(input: string): string | null {
  const value = input.trim()
  if (!value || /\s/.test(value)) return null
  if (/^(https?:\/\/|mailto:)/i.test(value)) return value
  if (value.startsWith('/') && !value.startsWith('//')) return value
  if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(value)) return `https://${value}`
  return null
}
