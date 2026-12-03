/**
 * 阅读态代码高亮（spec-library-editor 3.7、0.3 第 10 项）：按围栏上的语言名加载 CodeMirror 的语法包，
 * 用 @lezer/highlight 生成带 tok-* 类名的片段替换 <code> 的内容。编辑态的 CodeMirror 用同一个 classHighlighter，
 * 两种状态共用 style.css 里的 tok-* 颜色。只创建文本节点和 span，不经过 innerHTML。
 * 文档页发现正文里有代码块时才按需 import() 这个模块。
 */
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { classHighlighter, highlightCode } from '@lezer/highlight'

/** 给正文里的代码块标上语言（顶部显示）并高亮。重复调用时跳过已处理的块。 */
export async function highlightBlocks(container: HTMLElement): Promise<void> {
  for (const code of Array.from(container.querySelectorAll<HTMLElement>('pre > code'))) {
    const pre = code.parentElement!
    if (pre.dataset.lang !== undefined) continue
    const name = /(?:^|\s)language-([^\s]+)/.exec(code.className)?.[1]?.toLowerCase() ?? ''
    pre.dataset.lang = name || '纯文本'
    if (!name) continue
    const description = LanguageDescription.matchLanguageName(languages, name, true)
    if (!description) continue
    try {
      const support = description.support ?? await description.load()
      if (!code.isConnected) continue
      const text = code.textContent ?? ''
      const fragment = document.createDocumentFragment()
      highlightCode(text, support.language.parser.parse(text), classHighlighter, (chunk, classes) => {
        if (!classes) { fragment.append(chunk); return }
        const span = document.createElement('span')
        span.className = classes
        span.textContent = chunk
        fragment.append(span)
      }, () => fragment.append('\n'))
      code.replaceChildren(fragment)
    } catch {
      // 语法包加载失败（如断网）时保留纯文本
    }
  }
}
