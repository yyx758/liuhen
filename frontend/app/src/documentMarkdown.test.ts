// @vitest-environment jsdom
/** 阅读页渲染的小规则：标题显示文字（大纲、来源卡片、搜索结果）与图片宽度。 */
import { describe, expect, test } from 'vitest'
import { headingText, imageWidth, renderDocument } from './documentMarkdown'

describe('标题显示文字', () => {
  test.each([
    ['**map()和mapToInt()的差别**', 'map()和mapToInt()的差别'],
    ['**如何处理字符串中间的空格？**', '如何处理字符串中间的空格？'],
    ['`trim()` 与 *strip()*', 'trim() 与 strip()'],
    ['[链接文字](https://example.com) 后面', '链接文字 后面'],
    ['[[另一篇#小节|别名]] 和 [[目标]]', '别名 和 目标'],
    ['\\*不是强调\\*', '*不是强调*'],
    ['普通标题', '普通标题'],
  ])('%s', (raw, text) => { expect(headingText(raw)).toBe(text) })

  test('阅读页大纲用的标题路径仍是原文（定位要与后端对上号）', () => {
    const { headings } = renderDocument('# **加粗**\n\n正文', [])
    expect(headings[0]!.path).toEqual(['**加粗**'])
  })
})

describe('图片宽度', () => {
  test('title 里的 width=N 才算宽度', () => {
    expect(imageWidth('width=320')).toBe(320)
    expect(imageWidth(' width=320 ')).toBe(320)
    expect(imageWidth('width=10')).toBeNull()
    expect(imageWidth('图一')).toBeNull()
    expect(imageWidth(null)).toBeNull()
  })

  test('阅读页按宽度显示', () => {
    const src = '/documents/images/0123456789abcdef0123456789abcdef'
    expect(renderDocument(`![图](${src} "width=320")`, []).html).toContain('width="320"')
    expect(renderDocument(`![图](${src} "说明")`, []).html).not.toContain('width=')
  })
})
