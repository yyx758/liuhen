/**
 * 编辑器的节点视图（spec-library-editor 3.5）：ProseMirror 默认按 schema 的 toDOM 画节点，
 * 这里给图片、原始 HTML、互链换成自己画的 DOM，并接管点击。类似 Swing 里给某类单元格换一个 CellRenderer。
 */
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView, NodeView } from '@milkdown/kit/prose/view'
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state'
import { imageUrl } from '../api'
import { imagePlaceholder, imageWidth, imageWidthTitle, MIN_IMAGE_WIDTH, parseWikiTarget } from '../documentMarkdown'

export type Rect = { left: number; right: number; top: number; bottom: number }
export type ViewHooks = {
  /** 互链的目标标题是否有对应的笔记 */
  resolveWiki: (title: string) => boolean
  onClickWiki: (info: { value: string; pos: number; rect: Rect }) => void
  onClickRaw: (info: { value: string; pos: number; rect: Rect }) => void
}

const rectOf = (element: Element): Rect => {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
}

/** 互链显示的文字：有 |文字 时用它，否则用目标（与阅读态一致）。 */
export function wikiParts(value: string): { title: string; heading: string | null; text: string } {
  const [target = '', ...alias] = value.split('|')
  const { title, heading } = parseWikiTarget(target)
  return { title, heading, text: alias.join('|').trim() || target.trim() }
}

// ---------- 互链 ----------

/** 活着的互链视图：目录数据变化（新建、改名）后重新判断是否已解析。 */
const wikiViews = new Set<WikiView>()
export function refreshWikiViews() { for (const view of wikiViews) view.paint() }

class WikiView implements NodeView {
  dom: HTMLElement
  private node: ProseNode
  private view: EditorView
  private getPos: () => number | undefined
  private hooks: ViewHooks

  constructor(node: ProseNode, view: EditorView, getPos: () => number | undefined, hooks: ViewHooks) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.hooks = hooks
    this.dom = document.createElement('span')
    this.dom.contentEditable = 'false'
    this.dom.addEventListener('mousedown', event => event.preventDefault())
    this.dom.addEventListener('click', event => {
      event.preventDefault()
      const pos = this.getPos()
      if (pos === undefined) return
      this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)))
      this.hooks.onClickWiki({ value: this.node.attrs.value, pos, rect: rectOf(this.dom) })
    })
    wikiViews.add(this)
    this.paint()
  }
  paint() {
    const { title, text } = wikiParts(this.node.attrs.value)
    const resolved = Boolean(title) && this.hooks.resolveWiki(title)
    this.dom.className = `md-wiki${resolved ? '' : ' unresolved'}`
    this.dom.textContent = text
    this.dom.title = resolved ? `链接到「${title}」` : '资料库里没有这篇笔记'
  }
  update(node: ProseNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.paint()
    return true
  }
  selectNode() { this.dom.classList.add('selected') }
  deselectNode() { this.dom.classList.remove('selected') }
  ignoreMutation() { return true }
  destroy() { wikiViews.delete(this) }
}

export const wikiView = (hooks: ViewHooks) => (node: ProseNode, view: EditorView, getPos: () => number | undefined) =>
  new WikiView(node, view, getPos, hooks)

// ---------- 原始 HTML：灰底等宽的原文块，点击弹出文本框修改（PRD D3） ----------

class RawView implements NodeView {
  dom: HTMLElement
  private node: ProseNode
  private getPos: () => number | undefined
  private hooks: ViewHooks

  constructor(node: ProseNode, getPos: () => number | undefined, hooks: ViewHooks) {
    this.node = node
    this.getPos = getPos
    this.hooks = hooks
    this.dom = document.createElement('span')
    this.dom.className = 'md-raw'
    this.dom.contentEditable = 'false'
    this.dom.title = 'Markdown 原文，点击修改'
    this.dom.textContent = node.attrs.value
    this.dom.addEventListener('mousedown', event => event.preventDefault())
    this.dom.addEventListener('click', () => {
      const pos = this.getPos()
      if (pos !== undefined) this.hooks.onClickRaw({ value: this.node.attrs.value, pos, rect: rectOf(this.dom) })
    })
  }
  update(node: ProseNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.dom.textContent = node.attrs.value
    return true
  }
  selectNode() { this.dom.classList.add('selected') }
  deselectNode() { this.dom.classList.remove('selected') }
  ignoreMutation() { return true }
}

export const rawView = (hooks: ViewHooks) => (node: ProseNode, _view: EditorView, getPos: () => number | undefined) =>
  new RawView(node, getPos, hooks)

// ---------- 图片：下方的说明就是 alt（旧 D25）；右下角拖拽调节宽度，存在 title 里 ----------

class ImageView implements NodeView {
  dom: HTMLElement
  private img: HTMLImageElement
  /** 包住图片和右下角的拖拽手柄，手柄按图片定位 */
  private frame: HTMLElement
  private handle: HTMLElement
  /** 不加载的图片（外链、未上传）和加载失败的图片显示的文字，与阅读页一致 */
  private placeholder: HTMLElement
  private caption: HTMLInputElement
  private node: ProseNode
  private view: EditorView
  private getPos: () => number | undefined

  constructor(node: ProseNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.dom = document.createElement('span')
    this.dom.className = 'md-image'
    this.dom.contentEditable = 'false'
    this.img = document.createElement('img')
    this.img.draggable = false
    this.img.addEventListener('click', () => this.select())
    this.img.addEventListener('error', () => {
      if (!this.img.getAttribute('src')) return
      this.dom.classList.add('broken')
      this.placeholder.textContent = '图片无法显示'
    })
    this.img.addEventListener('load', () => this.dom.classList.remove('broken'))
    this.handle = document.createElement('span')
    this.handle.className = 'md-image-resize'
    this.handle.title = '拖动调节大小，双击恢复原始大小'
    this.handle.addEventListener('pointerdown', event => this.startResize(event))
    this.handle.addEventListener('dblclick', event => { event.preventDefault(); this.setWidth(null) })
    this.frame = document.createElement('span')
    this.frame.className = 'md-image-frame'
    this.frame.append(this.img, this.handle)
    this.placeholder = document.createElement('span')
    this.placeholder.className = 'image-missing'
    this.placeholder.addEventListener('click', () => this.select())
    this.caption = document.createElement('input')
    this.caption.className = 'md-image-caption'
    this.caption.placeholder = '写一句图片说明，AI 只能通过说明找到这张图'
    this.caption.maxLength = 200
    this.caption.addEventListener('input', () => this.setAlt(this.caption.value))
    this.caption.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); this.leave(1) }
      if (event.key === 'ArrowUp' || event.key === 'Escape') { event.preventDefault(); this.leave(-1) }
    })
    this.dom.append(this.frame, this.placeholder, this.caption)
    this.render()
  }
  private render() {
    const { src, alt, title } = this.node.attrs as { src: string; alt: string; title: string | null }
    // 只加载上传中的本地预览和站内图片；站内地址按部署的 API 前缀补全
    const placeholder = src.startsWith('blob:') ? null : imagePlaceholder(src, alt)
    const url = placeholder !== null ? '' : src.startsWith('blob:') ? src : imageUrl(src)
    if ((this.img.getAttribute('src') ?? '') !== url) {
      this.dom.classList.remove('broken')
      if (url) this.img.src = url
      else this.img.removeAttribute('src')
    }
    this.dom.classList.toggle('external', placeholder !== null)
    if (placeholder !== null) this.placeholder.textContent = placeholder
    this.img.alt = alt
    const width = imageWidth(title)
    this.img.style.width = width ? `${width}px` : ''
    if (document.activeElement !== this.caption) this.caption.value = alt
    this.dom.classList.toggle('uploading', src.startsWith('blob:'))
  }
  private select() {
    const pos = this.getPos()
    if (pos === undefined) return
    this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)))
    this.view.focus()
  }
  private setAlt(alt: string) {
    const pos = this.getPos()
    if (pos === undefined) return
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, 'alt', alt.replace(/[[\]\n]/g, '')))
  }
  /** 拖动右下角手柄：拖动中只改样式，松开时写一次 title，撤销一步就回到原来的大小。 */
  private startResize(event: PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = this.img.getBoundingClientRect().width
    // 不超过正文宽度；CSS 的 max-width:100% 也会兜底
    const maxWidth = Math.max(MIN_IMAGE_WIDTH, (this.dom.parentElement ?? this.view.dom).clientWidth)
    let width = startWidth
    this.handle.setPointerCapture(event.pointerId)
    this.dom.classList.add('resizing')
    const move = (moveEvent: PointerEvent) => {
      width = Math.min(maxWidth, Math.max(MIN_IMAGE_WIDTH, startWidth + moveEvent.clientX - startX))
      this.img.style.width = `${Math.round(width)}px`
    }
    const end = () => {
      this.handle.removeEventListener('pointermove', move)
      this.handle.removeEventListener('pointerup', end)
      this.handle.removeEventListener('pointercancel', end)
      this.dom.classList.remove('resizing')
      if (Math.round(width) !== Math.round(startWidth)) this.setWidth(width)
    }
    this.handle.addEventListener('pointermove', move)
    this.handle.addEventListener('pointerup', end)
    this.handle.addEventListener('pointercancel', end)
  }
  /** null 表示恢复原始大小（去掉 title）。 */
  private setWidth(width: number | null) {
    const pos = this.getPos()
    if (pos === undefined) return
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, 'title', width === null ? '' : imageWidthTitle(width)))
  }
  /** 从说明框回到正文：1 为图片之后，-1 为图片之前。 */
  private leave(direction: 1 | -1) {
    const pos = this.getPos()
    if (pos === undefined) return
    const { doc } = this.view.state
    const target = direction > 0 ? pos + this.node.nodeSize : pos
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.near(doc.resolve(target), direction)))
    this.view.focus()
  }
  update(node: ProseNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }
  selectNode() { this.dom.classList.add('selected') }
  deselectNode() { this.dom.classList.remove('selected') }
  /** 说明框里的按键、输入和手柄上的拖动交给自己处理，不让 ProseMirror 处理。 */
  stopEvent(event: Event) { return event.target === this.caption || event.target === this.handle }
  ignoreMutation() { return true }
}

export const imageView = () => (node: ProseNode, view: EditorView, getPos: () => number | undefined) =>
  new ImageView(node, view, getPos)
