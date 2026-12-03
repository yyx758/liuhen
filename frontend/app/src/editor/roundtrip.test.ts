// @vitest-environment jsdom
/**
 * Markdown 往返测试（spec-library-editor 3.3、PRD D4）：样例经编辑器"载入 → 输出"后，用现有渲染器渲染的结果不变，
 * 再往返一次输出不再变化。编辑器认不出、按原文块保留的写法（原始 HTML、front matter 等）要求逐字相同。
 */
import { describe, expect, test } from 'vitest'
import { Editor, defaultValueCtx, rootCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core'
import { insertTableCommand } from '@milkdown/kit/preset/gfm'
import { callCommand, getMarkdown } from '@milkdown/kit/utils'
import { renderDocument } from '../documentMarkdown'
import { configureMarkdown, markdownPlugins } from './markdown'

/** 样例原文：文件名 → 内容（Vite 在测试时按原文导入）。 */
const SAMPLES: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob<string>('./__samples__/*.md', { query: '?raw', import: 'default', eager: true }))
    .map(([path, content]) => [path.split('/').pop()!, content]),
)

/** 必须逐字写回的样例：编辑器把它们当原文块保留。 */
const VERBATIM = new Set(['edge-html.md', 'edge-frontmatter.md', 'edge-footnote.md', 'edge-math.md', 'edge-tasklist.md', 'edge-wikilink.md'])

/**
 * 已知差异（spec 0.3）：引用里"段落后紧跟列表、再隔空行接嵌套引用"时列表从紧凑变宽松，只影响列表项间距。
 * 这类样例只检查二次往返稳定和文字不丢。
 */
const LOOSE_LIST = new Set(['edge-quote-list.md'])

async function roundTrip(markdown: string): Promise<string> {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const editor = await Editor.make()
    .config(ctx => {
      ctx.set(rootCtx, root)
      ctx.set(defaultValueCtx, markdown)
      configureMarkdown(ctx)
    })
    .use(markdownPlugins)
    .create()
  const output = editor.action(getMarkdown())
  await editor.destroy()
  root.remove()
  return output.trimEnd()
}

/** 只比较语义：setext 标题改成 # 后会被识别成小节、多出锚点，这是规范化带来的变化，不算丢内容。 */
const render = (markdown: string) => renderDocument(markdown, []).html.replace(/ id="sec-\d+" data-section="\d+"/g, '')
const text = (markdown: string) => render(markdown).replace(/<[^>]+>/g, '').replace(/\s+/g, '')

const names = Object.keys(SAMPLES).sort()

describe('Markdown 往返', () => {
  test('样例集不为空', () => { expect(names.length).toBeGreaterThan(20) })

  test('新建的表格不设列对齐', async () => {
    const root = document.createElement('div')
    const editor = await Editor.make()
      .config(ctx => { ctx.set(rootCtx, root); configureMarkdown(ctx) })
      .use(markdownPlugins)
      .create()
    editor.action(callCommand(insertTableCommand.key, { row: 2, col: 2 }))
    const output = editor.action(getMarkdown())
    await editor.destroy()
    // 分隔行只有横线，没有表示对齐的冒号
    expect(output).toMatch(/^\| -+ \| -+ \|$/m)
    expect(output).not.toContain(':')
  })

  test('编辑器里新建的嵌套列表写成紧凑列表', async () => {
    const root = document.createElement('div')
    const editor = await Editor.make()
      .config(ctx => { ctx.set(rootCtx, root); configureMarkdown(ctx) })
      .use(markdownPlugins)
      .create()
    // 按默认属性建节点，相当于在编辑器里回车、Tab 新建的列表项
    const output = editor.action(ctx => {
      const schema = ctx.get(schemaCtx)
      const { bullet_list: list, list_item: item, paragraph } = schema.nodes
      const para = (value: string) => paragraph!.create(null, schema.text(value))
      const doc = schema.topNodeType.create(null, list!.create(null, [
        item!.create(null, [para('一'), list!.create(null, item!.create(null, para('二')))]),
        item!.create(null, para('三')),
      ]))
      return ctx.get(serializerCtx)(doc)
    })
    await editor.destroy()
    expect(output.trimEnd()).toBe('- 一\n  - 二\n- 三')
  })

  for (const name of names) {
    test(name, async () => {
      const source = SAMPLES[name]!.replace(/\r\n?/g, '\n').trimEnd()
      const output = await roundTrip(source)
      expect(await roundTrip(output), '二次往返应该稳定').toBe(output)
      if (LOOSE_LIST.has(name)) expect(text(output)).toBe(text(source))
      else expect(render(output)).toBe(render(source))
      if (VERBATIM.has(name)) expect(output).toBe(source)
    })
  }
})
