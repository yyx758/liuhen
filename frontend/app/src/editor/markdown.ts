/**
 * 编辑器与 Markdown 之间的转换规则（spec-library-editor 0.3 第 1–4 项），编辑器和往返测试共用。
 * Milkdown 的流程：Markdown --remark 解析--> mdast --parseMarkdown--> ProseMirror 文档；保存时反过来。
 */
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core'
import { commonmark, remarkPreserveEmptyLinePlugin } from '@milkdown/kit/preset/commonmark'
import { extendListItemSchemaForTask, gfm, remarkGFMPlugin, tableCellSchema, tableHeaderSchema } from '@milkdown/kit/preset/gfm'
import { $node, $remark } from '@milkdown/kit/utils'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import remarkFrontmatter from 'remark-frontmatter'

// remark 插件和 mdast 节点没有现成的类型可用，这里按最小结构描述。
type MdNode = { type: string; value?: string; embed?: boolean; children?: MdNode[] }
type RemarkThis = { data: () => { toMarkdownExtensions?: unknown[] } }

// ---------- 互链 [[标题#小节|文字]]、![[…]] ----------

/** 与后端 _WIKILINK、渲染器的规则一致：不跨行，里面不含方括号。 */
const WIKI = /(!?)\[\[([^[\]\n]+?)\]\]/g
const SKIP = new Set(['code', 'inlineCode', 'link', 'html'])

/** 把文字里的 [[…]] 切成 wikiLink 节点；输出时原样写回，不让 remark-stringify 把方括号转义。 */
function remarkWikiLink(this: RemarkThis) {
  const data = this.data()
  ;(data.toMarkdownExtensions ??= []).push({
    handlers: { wikiLink: (node: MdNode) => `${node.embed ? '!' : ''}[[${node.value}]]` },
  })
  const walk = (parent: MdNode) => {
    if (!parent.children || SKIP.has(parent.type)) return
    const next: MdNode[] = []
    for (const child of parent.children) {
      if (child.type !== 'text') { walk(child); next.push(child); continue }
      const text = child.value ?? ''
      let last = 0
      for (const match of text.matchAll(WIKI)) {
        if (match.index > last) next.push({ type: 'text', value: text.slice(last, match.index) })
        next.push({ type: 'wikiLink', value: match[2], embed: match[1] === '!' })
        last = match.index + match[0].length
      }
      if (last === 0) next.push(child)
      else if (last < text.length) next.push({ type: 'text', value: text.slice(last) })
    }
    parent.children = next
  }
  return (tree: MdNode) => walk(tree)
}

export const wikiRemark = $remark('wikiLink', () => remarkWikiLink as never)

/** 编辑器里的互链：不可拆开的行内节点，value 是方括号里的全部文字。显示由 views.ts 的节点视图负责。 */
export const wikiNode = $node('wiki_link', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  attrs: { value: { default: '' }, embed: { default: false } },
  // 节点的纯文本（大纲里的标题文字、复制为纯文本）：与阅读页显示的一致，有 |显示文字 时取显示文字
  leafText: node => {
    const [target = '', ...alias] = String(node.attrs.value).split('|')
    return alias.join('|').trim() || target.trim()
  },
  parseDOM: [{ tag: 'span[data-wiki]', getAttrs: (dom: HTMLElement) => ({ value: dom.dataset.wiki ?? '', embed: dom.dataset.embed === '1' }) }],
  toDOM: node => ['span', { 'data-wiki': node.attrs.value, 'data-embed': node.attrs.embed ? '1' : '0' }, node.attrs.value],
  parseMarkdown: {
    match: node => node.type === 'wikiLink',
    runner: (state, node, type) => { state.addNode(type, { value: node.value, embed: node.embed }) },
  },
  toMarkdown: {
    match: node => node.type.name === 'wiki_link',
    runner: (state, node) => { state.addNode('wikiLink', undefined, undefined, { value: node.attrs.value, embed: node.attrs.embed }) },
  },
}))

// ---------- front matter：只能改文字的"文档属性"块，原样写回 ----------

export const frontmatterRemark = $remark('frontmatter', () => remarkFrontmatter as never, ['yaml'] as never)

export const frontmatterNode = $node('frontmatter', () => ({
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  parseDOM: [{ tag: 'pre[data-frontmatter]', preserveWhitespace: 'full' as const }],
  toDOM: () => ['pre', { 'data-frontmatter': '', class: 'md-frontmatter', 'data-label': '文档属性' }, 0],
  parseMarkdown: {
    match: node => node.type === 'yaml',
    runner: (state, node, type) => {
      state.openNode(type)
      if (node.value) state.addText(String(node.value))
      state.closeNode()
    },
  },
  toMarkdown: {
    match: node => node.type.name === 'frontmatter',
    runner: (state, node) => { state.addNode('yaml', undefined, node.textContent) },
  },
}))

// ---------- 表格：新建的表格、新加的列不设对齐 ----------

/**
 * gfm 的单元格对齐默认是 left，新加的列会写成 `:-`（spec 0.3 第 9 项、PRD 5.5"新加的列不设对齐"）。
 * 默认改成 null：原有表格的对齐照旧读写，新建的单元格写成 `---`。
 */
type SpecWithAttrs = { attrs?: Record<string, { default?: unknown }> }
const noDefaultAlignment = (prev: (ctx: Ctx) => SpecWithAttrs) => (ctx: Ctx) => {
  const spec = prev(ctx)
  return { ...spec, attrs: { ...spec.attrs, alignment: { ...spec.attrs?.alignment, default: null } } }
}
const tableCell = tableCellSchema.extendSchema(noDefaultAlignment as never)
const tableHeader = tableHeaderSchema.extendSchema(noDefaultAlignment as never)

// ---------- 列表：新建的列表项是紧凑的 ----------

/**
 * commonmark 预设的列表项 spread 默认是 true：编辑器里新建、带子列表的项会写成"文字、空行、子列表"，
 * 整个列表在阅读页变成宽松列表（每项包一层 <p>，间距变大）。默认改成 false；从 Markdown 读入的项仍按原文。
 * 要在 gfm 扩展过的列表项（任务列表的 [ ]、[x]）上再扩展：同名节点只有最后注册的生效，直接扩展 commonmark 的会丢掉任务列表。
 */
const tightListItem = (prev: (ctx: Ctx) => SpecWithAttrs) => (ctx: Ctx) => {
  const spec = prev(ctx)
  return { ...spec, attrs: { ...spec.attrs, spread: { ...spec.attrs?.spread, default: false } } }
}
const listItem = extendListItemSchemaForTask.extendSchema(tightListItem as never)

// ---------- 组合 ----------

/**
 * 去掉 remarkPreserveEmptyLinePlugin：它把空段落写成 <br />，现有渲染器禁用原始 HTML，会把它显示成文字。
 * 代价是编辑时留的空段落保存后不保留（Markdown 本身表达不了）。
 */
const dropped = new Set<unknown>([remarkPreserveEmptyLinePlugin].flat(3))

export const markdownPlugins: MilkdownPlugin[] = [
  ...commonmark.filter(plugin => !dropped.has(plugin)),
  ...gfm,
  listItem,
  tableCell,
  tableHeader,
  frontmatterRemark,
  frontmatterNode,
  wikiRemark,
  wikiNode,
].flat()

/**
 * 输出写法：列表符号用 -（D4 的统一写法）。
 * 表格不按列宽补空格：补齐按字符数算，中文列反而对不齐，还让每次改一格都改动整张表的源码。
 * 分割线保持默认的 ***：写成 --- 时，以分割线开头的笔记再次打开会被当成 front matter。
 */
export function configureMarkdown(ctx: Ctx) {
  ctx.update(remarkStringifyOptionsCtx, prev => ({ ...prev, bullet: '-' as const }))
  ctx.set(remarkGFMPlugin.options.key, { tablePipeAlign: false })
}
