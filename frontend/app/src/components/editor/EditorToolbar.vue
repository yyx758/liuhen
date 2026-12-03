<script setup lang="ts">
/**
 * 编辑态的格式工具栏（PRD 5.5）：显示在顶部栏下方。按钮高亮表示光标所在位置当前的格式。
 * mousedown.prevent 让点击按钮时编辑器不失去焦点和选区。
 */
import type { ActiveState, MarkdownEditor } from '../../editor'
import { openMenu } from '../../libraryActions'
import Icon from '../Icon.vue'
import { BLOCK_CHOICES, blockLabel } from './blocks'

const props = defineProps<{ editor: MarkdownEditor; active: ActiveState }>()
const emit = defineEmits<{ link: []; image: [] }>()

function blockMenu(event: MouseEvent) {
  const current = props.active.block
  openMenu(event.currentTarget as Element, [
    { kind: 'label', label: '转换为' },
    ...BLOCK_CHOICES.map(choice => ({ label: choice.label, icon: choice.icon, checked: current === choice.kind, onSelect: () => props.editor.setBlock(choice.kind) })),
  ])
}
</script>

<template>
  <div class="lib-toolbar" role="toolbar" aria-label="格式" @mousedown.prevent>
    <button class="tb" type="button" title="撤销（Ctrl+Z）" aria-label="撤销" :disabled="!active.canUndo" @click="editor.undo()"><Icon name="undo" :size="16" /></button>
    <button class="tb" type="button" title="重做（Ctrl+Y）" aria-label="重做" :disabled="!active.canRedo" @click="editor.redo()"><Icon name="redo" :size="16" /></button>
    <span class="tb-sep" />
    <button class="tb tb-block" type="button" title="段落格式" aria-label="段落格式" aria-haspopup="menu" @click="blockMenu"><span>{{ blockLabel(active.block) }}</span><Icon name="chevron-down" :size="13" /></button>
    <span class="tb-sep" />
    <button class="tb" :class="{ on: active.strong }" type="button" title="加粗（Ctrl+B）" aria-label="加粗" @click="editor.toggleMark('strong')"><span class="g-b">B</span></button>
    <button class="tb" :class="{ on: active.emphasis }" type="button" title="斜体（Ctrl+I）" aria-label="斜体" @click="editor.toggleMark('emphasis')"><span class="g-i">I</span></button>
    <button class="tb" :class="{ on: active.strike }" type="button" title="删除线（Ctrl+Shift+X）" aria-label="删除线" @click="editor.toggleMark('strike')"><span class="g-s">S</span></button>
    <button class="tb" :class="{ on: active.code }" type="button" title="行内代码（Ctrl+E）" aria-label="行内代码" @click="editor.toggleMark('code')"><Icon name="code" :size="16" /></button>
    <span class="tb-sep" />
    <button class="tb" :class="{ on: active.block === 'ul' }" type="button" title="无序列表" aria-label="无序列表" @click="editor.setBlock('ul')"><Icon name="list" :size="17" /></button>
    <button class="tb" :class="{ on: active.block === 'ol' }" type="button" title="有序列表" aria-label="有序列表" @click="editor.setBlock('ol')"><Icon name="list-ordered" :size="17" /></button>
    <button class="tb" :class="{ on: active.block === 'quote' }" type="button" title="引用" aria-label="引用" @click="editor.setBlock('quote')"><Icon name="quote" :size="16" /></button>
    <button class="tb" :class="{ on: active.block === 'code' }" type="button" title="代码块" aria-label="代码块" @click="editor.setBlock('code')"><Icon name="codeblock" :size="16" /></button>
    <span class="tb-sep" />
    <button class="tb" :class="{ on: active.link }" type="button" title="链接（Ctrl+K）" aria-label="链接" @click="emit('link')"><Icon name="link" :size="16" /></button>
    <button class="tb" type="button" title="链接到笔记（也可以输入 [[）" aria-label="链接到笔记" @click="editor.startWikiLink()"><span class="g-mono">[[ ]]</span></button>
    <button class="tb" type="button" title="图片（也可以直接粘贴或拖入）" aria-label="图片" @click="emit('image')"><Icon name="image" :size="16" /></button>
    <button class="tb" type="button" title="表格" aria-label="表格" @click="editor.insertTable()"><Icon name="table" :size="16" /></button>
    <button class="tb" type="button" title="分割线" aria-label="分割线" @click="editor.insertHr()"><Icon name="minus" :size="16" /></button>
  </div>
</template>
