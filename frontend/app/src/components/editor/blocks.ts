/** 段落格式的选项：工具栏的"段落格式"、块手柄的"转换为"共用（PRD 5.5）。 */
import type { BlockKind } from '../../editor'

export const BLOCK_CHOICES: { kind: BlockKind; label: string; icon: string }[] = [
  { kind: 'p', label: '正文', icon: 'type' },
  { kind: 'h1', label: '标题 1', icon: 'type' },
  { kind: 'h2', label: '标题 2', icon: 'type' },
  { kind: 'h3', label: '标题 3', icon: 'type' },
  { kind: 'ul', label: '无序列表', icon: 'list' },
  { kind: 'ol', label: '有序列表', icon: 'list-ordered' },
  { kind: 'quote', label: '引用', icon: 'quote' },
  { kind: 'code', label: '代码块', icon: 'codeblock' },
]

export function blockLabel(kind: BlockKind): string {
  if (kind === 'table') return '表格'
  if (/^h[4-6]$/.test(kind)) return `标题 ${kind.slice(1)}`
  return BLOCK_CHOICES.find(choice => choice.kind === kind)?.label ?? '正文'
}
