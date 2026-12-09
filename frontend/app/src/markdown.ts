import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'

const parser = new MarkdownIt({ html: false, linkify: true, breaks: true })
const originalLinkOpen = parser.renderer.rules.link_open
parser.renderer.rules.link_open = (tokens, index, options, environment, renderer) => {
  const link = tokens[index]!
  link.attrSet('target', '_blank')
  link.attrSet('rel', 'noopener noreferrer')
  return originalLinkOpen
    ? originalLinkOpen(tokens, index, options, environment, renderer)
    : renderer.renderToken(tokens, index, options)
}

const cache = new Map<string, string>()

export function renderMarkdown(source: string): string {
  const cached = cache.get(source)
  if (cached !== undefined) return cached

  const html = DOMPurify.sanitize(parser.render(source), {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['target', 'rel'],
  })
  if (cache.size >= 200) cache.clear()
  cache.set(source, html)
  return html
}

// 后端 cite_answer 写在引用处的占位 ⟦N⟧，N 是来源序号（从 1 开始）。
const CITE_TOKEN = /⟦(\d+)⟧/g

/**
 * 带行内引用占位的回复：先按普通回复渲染并净化，再把占位换成编号（只插入数字，不引入外部内容）。
 * 用 span 而不是 button：button 总按行内块排版，后面的句号会被单独挤到下一行。
 */
export function renderCited(source: string): string {
  return renderMarkdown(source).replace(
    CITE_TOKEN, (_, n: string) => `<span class="cite" role="button" tabindex="0" data-cite="${n}" aria-label="来源 ${n}">${n}</span>`,
  )
}
