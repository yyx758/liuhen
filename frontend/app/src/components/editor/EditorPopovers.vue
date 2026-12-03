<script setup lang="ts">
/**
 * 编辑器的浮层（spec-library-editor 3.5）：插入菜单（/ 或 、）、互链选择（[[ 或 【【）、选区工具栏、
 * 链接输入与查看、互链查看、原始 HTML 修改、"改为纯文本"提示。
 * DocEditor 把编辑器的回调转到这里暴露的方法上（defineExpose，类似给父组件一个接口引用）。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { normalizeUrl, wikiParts, type ActiveState, type BlockKind, type LinkInfo, type MarkdownEditor, type Rect, type Trigger } from '../../editor'
import { depth, library, MAX_DEPTH, shortTime, sortByUpdated } from '../../library'
import { newDocument } from '../../libraryActions'
import type { DocumentTreeItem } from '../../api'
import Icon from '../Icon.vue'

const props = defineProps<{ editor: MarkdownEditor | null; active: ActiveState | null; documentId: number | null; category: string | null }>()
const emit = defineEmits<{ image: [] }>()
const router = useRouter()

// ---------- 插入菜单与互链选择 ----------

type SlashKey = BlockKind | 'image' | 'table' | 'hr' | 'doclink'
type SlashItem = { key: SlashKey; label: string; group: string; box?: string; icon?: string; md?: string; hint?: string; kw: string }
const SLASH_ITEMS: SlashItem[] = [
  { key: 'p', label: '正文', group: '基础', box: 'T', kw: 'p text zw zhengwen 正文 段落 文本' },
  { key: 'h1', label: '一级标题', group: '基础', box: 'H1', md: '#', kw: 'h1 heading bt biaoti 标题 一级' },
  { key: 'h2', label: '二级标题', group: '基础', box: 'H2', md: '##', kw: 'h2 heading bt biaoti 标题 二级' },
  { key: 'h3', label: '三级标题', group: '基础', box: 'H3', md: '###', kw: 'h3 heading bt biaoti 标题 三级' },
  { key: 'ul', label: '无序列表', group: '基础', icon: 'list', md: '-', kw: 'ul list lb liebiao 列表 无序 bullet wx' },
  { key: 'ol', label: '有序列表', group: '基础', icon: 'list-ordered', md: '1.', kw: 'ol list lb liebiao 列表 有序 number yx' },
  { key: 'quote', label: '引用', group: '基础', icon: 'quote', md: '>', kw: 'quote yy yinyong 引用 blockquote' },
  { key: 'code', label: '代码块', group: '基础', icon: 'codeblock', md: '```', kw: 'code dm daima 代码 pre' },
  { key: 'image', label: '图片', group: '插入', icon: 'image', hint: '也可以直接粘贴或拖入', kw: 'image img tp tupian 图片 照片 截图' },
  { key: 'table', label: '表格', group: '插入', icon: 'table', hint: 'Tab 跳到下一格，最后一格再按 Tab 加一行', kw: 'table bg biaoge 表格' },
  { key: 'hr', label: '分割线', group: '插入', icon: 'minus', md: '---', kw: 'hr divider fgx fengexian 分割线 分隔' },
  { key: 'doclink', label: '链接到笔记', group: '插入', box: '[[', md: '[[', hint: '阅读时点一下就能跳过去', kw: 'link lj lianjie 链接 互链 笔记 doc wiki' },
]

type ListPop = { trigger: Trigger; fromHandle: boolean }
const list = ref<ListPop | null>(null)
const index = ref(0)
const listEl = ref<HTMLElement | null>(null)
let expectHandle = false

const slashItems = computed(() => {
  if (list.value?.trigger.kind !== 'slash') return []
  const query = list.value.trigger.query.toLowerCase()
  return SLASH_ITEMS.filter(item => !query || `${item.kw} ${item.label}`.toLowerCase().includes(query))
})
const slashGroups = computed(() => ['基础', '插入']
  .map(name => ({ name, items: slashItems.value.filter(item => item.group === name) }))
  .filter(group => group.items.length))

type WikiItem = { doc: DocumentTreeItem | null; title: string }
const wikiItems = computed<WikiItem[]>(() => {
  if (list.value?.trigger.kind !== 'wiki') return []
  const raw = list.value.trigger.query.trim()
  const query = raw.toLowerCase()
  const all = [...library.items.values()].filter(doc => doc.id !== props.documentId)
  const items: WikiItem[] = sortByUpdated(all.filter(doc => !query || doc.title.toLowerCase().includes(query))).slice(0, 8).map(doc => ({ doc, title: doc.title }))
  if (raw && !all.some(doc => doc.title.trim() === raw)) items.push({ doc: null, title: raw })
  return items
})
const listLength = computed(() => (list.value?.trigger.kind === 'slash' ? slashItems.value.length : wikiItems.value.length))

function onTrigger(trigger: Trigger | null) {
  if (!trigger) { list.value = null; return }
  const previous = list.value?.trigger
  const same = previous && previous.from === trigger.from && previous.kind === trigger.kind
  list.value = { trigger, fromHandle: same ? list.value!.fromHandle : expectHandle }
  expectHandle = false
  if (!same || previous.query !== trigger.query) index.value = 0
  panel.value = null
}

function chooseSlash(item: SlashItem) {
  const editor = props.editor
  const pop = list.value
  if (!editor || !pop) return
  list.value = null
  editor.deleteRange(pop.trigger.from, pop.trigger.to)
  switch (item.key) {
    case 'image': emit('image'); break
    case 'table': editor.insertTable(); break
    case 'hr': editor.insertHr(); break
    case 'doclink': editor.startWikiLink(); break
    default: editor.setBlock(item.key)
  }
}

function chooseWiki(item: WikiItem) {
  const editor = props.editor
  const pop = list.value
  if (!editor || !pop) return
  list.value = null
  editor.insertWiki(pop.trigger.from, pop.trigger.to, item.title, pop.trigger.embed)
}

function chooseCurrent() {
  if (list.value?.trigger.kind === 'slash') { const item = slashItems.value[index.value]; if (item) chooseSlash(item) }
  else { const item = wikiItems.value[index.value]; if (item) chooseWiki(item) }
}

/** 列表打开时接管 ↑↓、回车、Tab、Esc；其他按键交还编辑器。 */
function onKey(event: KeyboardEvent): boolean {
  const pop = list.value
  if (!pop) {
    if (event.key === 'Escape' && (panel.value || pasted.value)) { closePanel(); pasted.value = null; return true }
    return false
  }
  const count = listLength.value
  if (event.key === 'ArrowDown' && count) { index.value = (index.value + 1) % count; scrollActive(); return true }
  if (event.key === 'ArrowUp' && count) { index.value = (index.value - 1 + count) % count; scrollActive(); return true }
  if ((event.key === 'Enter' || event.key === 'Tab') && count) { chooseCurrent(); return true }
  if (event.key === 'Escape') {
    list.value = null
    props.editor?.dismissTrigger(pop.trigger.from)
    // 块手柄的 + 插入的 / 是我们输入的，关闭时一并删掉
    if (pop.fromHandle) props.editor?.deleteRange(pop.trigger.from, pop.trigger.to)
    return true
  }
  return false
}

function scrollActive() {
  void nextTick(() => listEl.value?.querySelector('.ed-item.active')?.scrollIntoView({ block: 'nearest' }))
}

// ---------- 链接、互链、原始 HTML ----------

type Panel =
  | { kind: 'link'; from: number; to: number; needText: boolean; href: string; text: string; error: string; rect: Rect }
  | { kind: 'linkview'; link: LinkInfo; rect: Rect }
  | { kind: 'wiki'; pos: number; value: string; rect: Rect }
  | { kind: 'raw'; pos: number; value: string; rect: Rect }
const panel = ref<Panel | null>(null)
const panelEl = ref<HTMLElement | null>(null)

function closePanel(focus = true) {
  panel.value = null
  if (focus) props.editor?.focus()
}

/** Ctrl+K、工具栏、选区工具栏、链接查看里的"编辑"。 */
function openLink(existing?: LinkInfo) {
  const editor = props.editor
  if (!editor) return
  const link = existing ?? editor.linkAtSelection()
  const selection = editor.selectionText()
  const from = link ? link.from : selection.from
  const to = link ? link.to : selection.to
  const start = editor.rectAt(from)
  const end = editor.rectAt(to)
  list.value = null
  panel.value = { kind: 'link', from, to, needText: from === to, href: link?.href ?? '', text: '', error: '', rect: { ...end, left: start.left } }
  void nextTick(() => panelEl.value?.querySelector<HTMLInputElement>('input')?.focus())
}

function submitLink() {
  const current = panel.value
  if (current?.kind !== 'link' || !props.editor) return
  if (!current.href.trim()) { closePanel(); return }
  const href = normalizeUrl(current.href)
  if (!href) { current.error = '只支持 http、https、mailto 和站内地址（以 / 开头）。'; return }
  panel.value = null
  props.editor.setLink(current.from, current.to, href, current.needText ? (current.text.trim() || href) : undefined)
}

function openLinkView(info: LinkInfo & { rect: Rect }) {
  list.value = null
  panel.value = { kind: 'linkview', link: info, rect: info.rect }
}

function openExternal(href: string) {
  if (href.startsWith('/')) void router.push(href)
  else window.open(href, '_blank', 'noopener,noreferrer')
  panel.value = null
}

function openWiki(info: { value: string; pos: number; rect: Rect }) {
  list.value = null
  panel.value = { kind: 'wiki', ...info }
}

const wikiTarget = computed(() => {
  if (panel.value?.kind !== 'wiki') return null
  const parts = wikiParts(panel.value.value)
  const docs = sortByUpdated([...library.items.values()].filter(doc => doc.title.trim() === parts.title))
  return { ...parts, doc: docs[0] ?? null }
})

function followWiki() {
  const target = wikiTarget.value
  if (!target?.doc) return
  panel.value = null
  void router.push({ path: `/library/${target.doc.id}`, query: target.heading ? { h: [target.heading] } : {} })
}

/** 未解析的互链"新建这篇"：作为当前笔记的子笔记新建（层数满了就放到同一分类）。 */
function createFromWiki() {
  const target = wikiTarget.value
  if (!target) return
  panel.value = null
  const id = props.documentId
  if (id !== null && depth(id) < MAX_DEPTH) newDocument({ parentId: id, title: target.title })
  else newDocument({ category: props.category, title: target.title })
}

function removeWiki() {
  if (panel.value?.kind !== 'wiki') return
  const { pos } = panel.value
  panel.value = null
  props.editor?.updateWiki(pos, null)
}

function openRaw(info: { value: string; pos: number; rect: Rect }) {
  list.value = null
  panel.value = { kind: 'raw', ...info }
  void nextTick(() => panelEl.value?.querySelector('textarea')?.focus())
}

function submitRaw() {
  if (panel.value?.kind !== 'raw') return
  const { pos, value } = panel.value
  panel.value = null
  props.editor?.updateRaw(pos, value)
}

// ---------- 选区工具栏 ----------

const showBubble = computed(() => Boolean(props.active?.selection) && !list.value && !panel.value)

function bubbleBlock(kind: BlockKind) {
  props.editor?.setBlock(kind)
}

// ---------- 粘贴提示 ----------

const pasted = ref<string | null>(null)
let pastedTimer: ReturnType<typeof setTimeout> | undefined
function markdownPaste(text: string) {
  pasted.value = text
  clearTimeout(pastedTimer)
  pastedTimer = setTimeout(() => { pasted.value = null }, 8000)
}
function pasteAsPlain() {
  const text = pasted.value
  pasted.value = null
  if (!text || !props.editor) return
  props.editor.undo()
  props.editor.pastePlain(text)
}

// ---------- 定位 ----------

const listStyle = ref<Record<string, string>>({})
const panelStyle = ref<Record<string, string>>({})
const bubbleStyle = ref<Record<string, string>>({})
const bubbleEl = ref<HTMLElement | null>(null)

/** 默认放在目标下方，放不下时放到上方；水平方向不超出窗口。 */
function place(element: HTMLElement | null, rect: Rect): Record<string, string> {
  if (!element) return {}
  const width = element.offsetWidth
  const height = element.offsetHeight
  const left = Math.max(8, Math.min(rect.left, innerWidth - width - 8))
  let top = rect.bottom + 6
  if (top + height > innerHeight - 8) top = Math.max(8, rect.top - height - 6)
  return { left: `${left}px`, top: `${top}px` }
}

function placeBubble() {
  const rect = props.active?.selection
  const element = bubbleEl.value
  if (!rect || !element) return
  const width = element.offsetWidth
  let top = rect.top - element.offsetHeight - 8
  if (top < 64) top = rect.bottom + 8
  const left = Math.max(8, Math.min((rect.left + rect.right) / 2 - width / 2, innerWidth - width - 8))
  bubbleStyle.value = { left: `${left}px`, top: `${top}px` }
}

watch(() => [list.value?.trigger.from, list.value?.trigger.kind, listLength.value] as const, () => {
  void nextTick(() => { if (list.value) listStyle.value = place(listEl.value, list.value.trigger.rect) })
})
watch(panel, () => {
  void nextTick(() => { if (panel.value) panelStyle.value = place(panelEl.value, panel.value.rect) })
})
watch(() => props.active?.selection, () => { void nextTick(placeBubble) })

/** 正文滚动时：列表跟着触发位置走，其余浮层关闭。 */
function onScroll(event: Event) {
  const target = event.target as Node
  if (listEl.value?.contains(target) || panelEl.value?.contains(target)) return
  if (list.value && props.editor) {
    const rect = props.editor.rectAt(list.value.trigger.from)
    list.value = { ...list.value, trigger: { ...list.value.trigger, rect } }
    void nextTick(() => { if (list.value) listStyle.value = place(listEl.value, list.value.trigger.rect) })
  }
  if (panel.value) panel.value = null
}
function onPointer(event: PointerEvent) {
  if (panel.value && panelEl.value && !panelEl.value.contains(event.target as Node)) panel.value = null
}

onMounted(() => {
  document.addEventListener('scroll', onScroll, true)
  document.addEventListener('pointerdown', onPointer, true)
})
onUnmounted(() => {
  document.removeEventListener('scroll', onScroll, true)
  document.removeEventListener('pointerdown', onPointer, true)
  clearTimeout(pastedTimer)
})

defineExpose({
  onTrigger, onKey, openLink, openLinkView, openWiki, openRaw, markdownPaste,
  /** 块手柄的 + 马上会输入 /：这次打开的插入菜单按 Esc 时删掉它 */
  expectHandleSlash: () => { expectHandle = true },
})
</script>

<template>
  <Teleport to="body">
    <!-- 插入菜单 -->
    <div v-if="list?.trigger.kind === 'slash'" ref="listEl" class="ed-pop ed-slash" role="listbox" aria-label="插入" :style="listStyle" @mousedown.prevent>
      <template v-for="group in slashGroups" :key="group.name">
        <div v-if="!list.trigger.query" class="ed-label">{{ group.name }}</div>
        <button
          v-for="item in group.items" :key="item.key" type="button" class="ed-item" role="option"
          :class="{ active: slashItems[index] === item }" :aria-selected="slashItems[index] === item"
          @mousemove="index = slashItems.indexOf(item)" @click="chooseSlash(item)"
        >
          <span class="ed-box"><Icon v-if="item.icon" :name="item.icon" :size="15" /><template v-else>{{ item.box }}</template></span>
          <span class="ed-text"><span>{{ item.label }}</span><small v-if="item.hint">{{ item.hint }}</small></span>
          <span v-if="item.md" class="ed-md">{{ item.md }}</span>
        </button>
      </template>
      <div v-if="!slashItems.length" class="ed-empty">没有匹配的内容，按 Esc 关闭</div>
      <template v-else><div class="ed-sep" /><div class="ed-label">↑↓ 选择 · 回车确认 · Esc 关闭</div></template>
    </div>

    <!-- 互链选择 -->
    <div v-else-if="list?.trigger.kind === 'wiki'" ref="listEl" class="ed-pop ed-picker" role="listbox" aria-label="链接到笔记" :style="listStyle" @mousedown.prevent>
      <div class="ed-label">链接到笔记</div>
      <button
        v-for="(item, k) in wikiItems" :key="item.doc?.id ?? `new-${item.title}`" type="button" class="ed-item" role="option"
        :class="{ active: index === k }" :aria-selected="index === k" @mousemove="index = k" @click="chooseWiki(item)"
      >
        <span class="ed-ic"><Icon :name="item.doc ? 'file' : 'plus'" :size="15" /></span>
        <span v-if="item.doc" class="ed-text"><span>{{ item.doc.title }}</span><small>{{ item.doc.category ?? '未分类' }} · {{ shortTime(item.doc.updated_at) }}</small></span>
        <span v-else class="ed-text"><span>链接到「{{ item.title }}」</span><small>还没有这篇笔记，先留一个链接，之后可以一键新建</small></span>
      </button>
      <div v-if="!wikiItems.length" class="ed-empty">输入标题里的字来查找</div>
    </div>

    <!-- 选区工具栏 -->
    <div v-if="showBubble && active" ref="bubbleEl" class="ed-bubble" role="toolbar" aria-label="选中文字的格式" :style="bubbleStyle" @mousedown.prevent>
      <button type="button" :class="{ on: active.strong }" title="加粗（Ctrl+B）" @click="editor?.toggleMark('strong')"><span class="g-b">B</span></button>
      <button type="button" :class="{ on: active.emphasis }" title="斜体（Ctrl+I）" @click="editor?.toggleMark('emphasis')"><span class="g-i">I</span></button>
      <button type="button" :class="{ on: active.strike }" title="删除线（Ctrl+Shift+X）" @click="editor?.toggleMark('strike')"><span class="g-s">S</span></button>
      <button type="button" :class="{ on: active.code }" title="行内代码（Ctrl+E）" @click="editor?.toggleMark('code')"><Icon name="code" :size="15" /></button>
      <button type="button" :class="{ on: active.link }" title="链接（Ctrl+K）" @click="openLink()"><Icon name="link" :size="15" /></button>
      <span class="ed-bsep" />
      <button type="button" :class="{ on: active.block === 'h1' }" title="一级标题" @click="bubbleBlock('h1')"><span class="g-h">H1</span></button>
      <button type="button" :class="{ on: active.block === 'h2' }" title="二级标题" @click="bubbleBlock('h2')"><span class="g-h">H2</span></button>
      <button type="button" :class="{ on: active.block === 'h3' }" title="三级标题" @click="bubbleBlock('h3')"><span class="g-h">H3</span></button>
      <button type="button" :class="{ on: active.block === 'quote' }" title="引用" @click="bubbleBlock('quote')"><Icon name="quote" :size="15" /></button>
    </div>

    <!-- 链接输入 -->
    <div v-if="panel?.kind === 'link'" ref="panelEl" class="ed-pop ed-linkpop" :style="panelStyle" @keydown.enter.prevent="submitLink" @keydown.esc.prevent="closePanel()">
      <input v-if="panel.needText" v-model="panel.text" placeholder="链接文字" aria-label="链接文字" maxlength="200" />
      <input v-model="panel.href" placeholder="粘贴链接，例如 https://…" aria-label="链接地址" maxlength="2000" @input="panel.error = ''" />
      <div v-if="panel.error" class="ed-error" role="alert">{{ panel.error }}</div>
      <div class="ed-row"><button class="text-btn" type="button" @click="closePanel()">取消</button><button class="solid" type="button" @click="submitLink">确定</button></div>
    </div>

    <!-- 点击链接 -->
    <div v-else-if="panel?.kind === 'linkview'" ref="panelEl" class="ed-pop ed-linkview" :style="panelStyle" @mousedown.prevent>
      <span class="ed-lv-text" :title="panel.link.href">{{ panel.link.href }}</span>
      <button type="button" @click="openExternal(panel.link.href)"><Icon name="open" :size="14" />打开</button>
      <button type="button" @click="openLink(panel.link)">编辑</button>
      <button type="button" @click="editor?.removeLink(panel.link.from, panel.link.to); panel = null">移除</button>
    </div>

    <!-- 点击互链 -->
    <div v-else-if="panel?.kind === 'wiki' && wikiTarget" ref="panelEl" class="ed-pop ed-linkview" :style="panelStyle" @mousedown.prevent>
      <template v-if="wikiTarget.doc">
        <span class="ed-lv-text">链接到 <b>{{ wikiTarget.title }}</b><template v-if="wikiTarget.heading"> › {{ wikiTarget.heading }}</template></span>
        <button type="button" @click="followWiki"><Icon name="open" :size="14" />打开</button>
      </template>
      <template v-else>
        <span class="ed-lv-text">资料库里没有「<b>{{ wikiTarget.title }}</b>」</span>
        <button type="button" @click="createFromWiki"><Icon name="plus" :size="14" />新建这篇</button>
      </template>
      <button type="button" @click="removeWiki">移除</button>
    </div>

    <!-- 原始 HTML -->
    <div v-else-if="panel?.kind === 'raw'" ref="panelEl" class="ed-pop ed-rawpop" :style="panelStyle" @keydown.esc.prevent="closePanel()" @keydown.ctrl.enter.prevent="submitRaw" @keydown.meta.enter.prevent="submitRaw">
      <textarea v-model="panel.value" aria-label="Markdown 原文" spellcheck="false" />
      <p class="ed-note">编辑器不认识的写法按原文保留，保存时原样写回；清空即删除。Ctrl+Enter 确定。</p>
      <div class="ed-row"><button class="text-btn" type="button" @click="closePanel()">取消</button><button class="solid" type="button" @click="submitRaw">确定</button></div>
    </div>

    <div v-if="pasted !== null" class="ed-notice" role="status">已按 Markdown 转换格式。<button type="button" @mousedown.prevent @click="pasteAsPlain">改为纯文本</button></div>
  </Teleport>
</template>
