<script setup lang="ts">
/** "快捷键与 Markdown 写法"说明（PRD 5.4、5.5）：不会 Markdown 也能写，习惯 Markdown 的写法照样自动转换。 */
import { onMounted, onUnmounted } from 'vue'
import Icon from '../Icon.vue'

const emit = defineEmits<{ close: [] }>()
const ROWS: [string, string[], string[]][] = [
  ['标题', ['/ 菜单，或 Ctrl+Alt+1～3'], ['#、##、### 加空格']],
  ['列表', ['/ 菜单或工具栏；Tab 缩进、Shift+Tab 取消缩进'], ['- 或 1. 加空格']],
  ['引用', ['/ 菜单、工具栏、选中文字后的浮动工具栏'], ['> 加空格（中文输入法下 》 也行）']],
  ['代码块', ['/ 菜单或工具栏；末尾连按两次回车或按 ↓ 移出'], ['``` 或 ··· 后回车，可以跟语言名']],
  ['分割线', ['/ 菜单或工具栏'], ['---']],
  ['加粗 / 斜体', ['Ctrl+B / Ctrl+I'], ['**文字** / *文字*']],
  ['删除线', ['Ctrl+Shift+X'], ['~~文字~~']],
  ['行内代码', ['Ctrl+E'], ['`代码`']],
  ['链接', ['Ctrl+K；选中文字后直接粘贴网址'], ['[文字](网址)']],
  ['链接到笔记', ['输入 [[（中文输入法 【【）后选择'], ['[[标题]]、[[标题#小节]]']],
  ['图片', ['粘贴、拖入，或 / 菜单'], ['—']],
  ['保存', ['自动保存；Ctrl+S 立即保存'], ['—']],
  ['收起目录', ['Ctrl+\\'], ['—']],
]
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close')
}
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <section class="modal wide" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
      <div class="modal-head"><div><h2 id="shortcuts-title">快捷键与 Markdown 写法</h2><p>不会 Markdown 也能写：用 / 菜单、工具栏或选中文字后的浮动工具栏。习惯 Markdown 的话，右列的写法会自动转换。</p></div><button class="close-btn" type="button" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="20" /></button></div>
      <table class="lib-keys">
        <thead><tr><th>想要</th><th>直接操作</th><th>Markdown 写法（可选）</th></tr></thead>
        <tbody><tr v-for="[name, direct, markdown] in ROWS" :key="name"><td>{{ name }}</td><td>{{ direct.join('') }}</td><td><code>{{ markdown.join('') }}</code></td></tr></tbody>
      </table>
      <div class="modal-actions"><button type="button" class="solid" @click="emit('close')">知道了</button></div>
    </section>
  </div>
</template>
