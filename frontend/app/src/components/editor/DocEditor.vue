<script setup lang="ts">
/**
 * 文档页编辑态的正文编辑器（spec-library-editor 3.4、3.5）：挂载编辑器、渲染浮层和块手柄，工具栏传送到顶部栏下方。
 * 文档页第一次进入编辑态时才按需加载这个组件（连同 src/editor/），阅读页不加载编辑器代码。
 * 标题、分类、自动保存在 DocumentPage；这里通过 ready 事件把编辑器控制器交给它。
 */
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { api } from '../../api'
import { createMarkdownEditor, type ActiveState, type MarkdownEditor } from '../../editor'
import { library } from '../../library'
import { openMenu, type MenuItem } from '../../libraryActions'
import { state } from '../../state'
import Icon from '../Icon.vue'
import { BLOCK_CHOICES } from './blocks'
import EditorPopovers from './EditorPopovers.vue'
import EditorToolbar from './EditorToolbar.vue'

const props = defineProps<{
  /** 初始 Markdown，只在挂载时读取 */
  content: string
  documentId: number | null
  category: string | null
}>()
const emit = defineEmits<{ ready: [editor: MarkdownEditor]; change: [] }>()

const wrap = ref<HTMLElement | null>(null)
const root = ref<HTMLElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const popovers = ref<InstanceType<typeof EditorPopovers> | null>(null)
// 控制器是普通对象，不需要 Vue 深层追踪（shallowRef 只追踪引用本身）
const editor = shallowRef<MarkdownEditor | null>(null)
const active = ref<ActiveState | null>(null)
const failed = ref('')

/** 目录里的全部标题：判断互链是否已解析（去掉 #小节 和 |显示文字 后与某篇笔记标题相同）。 */
const titles = computed(() => new Set([...library.items.values()].map(doc => doc.title.trim())))
watch(titles, () => editor.value?.refreshWiki())

onMounted(async () => {
  try {
    const instance = await createMarkdownEditor(root.value!, props.content, {
      resolveWiki: title => titles.value.has(title),
      onClickWiki: info => popovers.value?.openWiki(info),
      onClickRaw: info => popovers.value?.openRaw(info),
      onChange: () => emit('change'),
      onActive: value => { active.value = value },
      onTrigger: trigger => popovers.value?.onTrigger(trigger),
      onKey: event => { handle.value = null; return popovers.value?.onKey(event) ?? false },
      onLinkShortcut: () => popovers.value?.openLink(),
      onClickLink: info => popovers.value?.openLinkView(info),
      onMarkdownPaste: text => popovers.value?.markdownPaste(text),
      onNotice: message => { state.toast = message },
      uploadImage: async file => (await api.uploadImage(file)).url,
    })
    if (!root.value) { await instance.destroy(); return } // 加载期间已经离开
    editor.value = instance
    emit('ready', instance)
  } catch (error) {
    failed.value = error instanceof Error ? error.message : '编辑器加载失败'
  }
})
onUnmounted(() => { void editor.value?.destroy() })

// ---------- 图片 ----------

function pickImage() { fileInput.value?.click() }
function onPick(event: Event) {
  const element = event.target as HTMLInputElement
  const files = Array.from(element.files || [])
  element.value = ''
  if (files.length) void editor.value?.insertImages(files)
}

// ---------- 块手柄 ----------

const handle = ref<{ pos: number; top: number; atomic: boolean } | null>(null)

function onMove(event: MouseEvent) {
  const instance = editor.value
  if (!instance || !wrap.value || (event.target as HTMLElement).closest('.ed-handle')) return
  const block = instance.blockAt(event.clientY)
  if (!block) { handle.value = null; return }
  const top = wrap.value.getBoundingClientRect().top
  const height = block.rect.bottom - block.rect.top
  // 手柄与块的第一行对齐；表格、代码块有自己的顶部区域
  const offset = block.type === 'hr' ? (height - 24) / 2
    : block.type === 'table' ? 20
      : block.type === 'code_block' ? 6
        : (Math.min(height, block.lineHeight) - 24) / 2
  handle.value = { pos: block.pos, top: block.rect.top - top + offset, atomic: block.atomic }
}

function addBelow() {
  const current = handle.value
  if (!current || !editor.value) return
  handle.value = null
  popovers.value?.expectHandleSlash()
  editor.value.slashAfter(current.pos)
}

function blockMenu(event: MouseEvent) {
  const current = handle.value
  const instance = editor.value
  if (!current || !instance) return
  const items: MenuItem[] = []
  if (!current.atomic) {
    instance.selectBlock(current.pos)
    const kind = instance.active().block
    items.push(
      { kind: 'label', label: '转换为' },
      ...BLOCK_CHOICES.map(choice => ({ label: choice.label, icon: choice.icon, checked: kind === choice.kind, onSelect: () => { instance.selectBlock(current.pos); instance.setBlock(choice.kind) } })),
      { kind: 'separator' },
    )
  }
  items.push({ label: '删除这一段', icon: 'trash', danger: true, onSelect: () => instance.deleteBlock(current.pos) })
  openMenu(event.currentTarget as Element, items)
}

defineExpose({ pickImage })
</script>

<template>
  <div ref="wrap" class="lib-editor-wrap" @mousemove="onMove" @mouseleave="handle = null">
    <div v-if="failed" class="notice" role="alert">{{ failed }}</div>
    <p v-else-if="!editor" class="tiny">正在加载编辑器…</p>
    <div ref="root" class="markdown-content document-body lib-editor" />
    <div v-if="handle" class="ed-handle show" :style="{ top: `${handle.top}px` }" @mousedown.prevent>
      <button type="button" title="在下方插入" aria-label="在下方插入" @click="addBelow"><Icon name="plus" :size="15" /></button>
      <button type="button" title="转换或删除这一段" aria-label="块操作" aria-haspopup="menu" @click="blockMenu"><Icon name="grip" :size="15" /></button>
    </div>
    <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden @change="onPick" />
    <EditorPopovers ref="popovers" :editor="editor" :active="active" :document-id="documentId" :category="category" @image="pickImage" />
    <Teleport to="#lib-editor-toolbar" defer>
      <EditorToolbar v-if="editor && active" :editor="editor" :active="active" @link="popovers?.openLink()" @image="pickImage" />
    </Teleport>
  </div>
</template>
