<script setup lang="ts">
/**
 * 对话回复下方的来源（spec 4.9）：由服务端生成，平时折叠成一行"笔记 · N 处"，展开后按笔记分组。
 * 序号与回复里的行内编号一致（sources 的下标 + 1）；点击小节进入文档详情页并按 D17 定位。全部按纯文本显示。
 */
import { computed, nextTick, ref } from 'vue'
import { RouterLink } from 'vue-router'
import type { DocumentSource } from '../api'
import { headingText } from '../documentMarkdown'
import Icon from './Icon.vue'

const props = defineProps<{ sources: DocumentSource[] }>()

/** 一篇笔记超过 FOLD_AFTER + 1 处时，只先显示前 FOLD_AFTER 处。 */
const FOLD_AFTER = 3

type Item = DocumentSource & { n: number }
type Group = { documentId: number; title: string; items: Item[]; common: string[] }

const open = ref(false)
const expanded = ref(new Set<number>())
const highlighted = ref<number | null>(null)
const root = ref<HTMLElement | null>(null)

const groups = computed<Group[]>(() => {
  const byDocument = new Map<number, Group>()
  props.sources.forEach((source, index) => {
    let group = byDocument.get(source.document_id)
    if (!group) {
      group = { documentId: source.document_id, title: source.title, items: [], common: [] }
      byDocument.set(source.document_id, group)
    }
    group.items.push({ ...source, n: index + 1 })
  })
  for (const group of byDocument.values()) {
    // 多处引用共有的上级标题提到卡片副标题，每行只显示剩下的部分。
    if (group.items.length < 2) continue
    const [first, ...rest] = group.items.map(item => item.heading_path)
    for (const [depth, heading] of first!.entries()) {
      if (!rest.every(path => path[depth] === heading)) break
      group.common.push(heading)
    }
  }
  return [...byDocument.values()]
})

function shown(group: Group) {
  const all = expanded.value.has(group.documentId) || group.items.length <= FOLD_AFTER + 1
  return all ? group.items : group.items.slice(0, FOLD_AFTER)
}

function toggleDocument(group: Group, value: boolean) {
  const next = new Set(expanded.value)
  if (value) next.add(group.documentId)
  else next.delete(group.documentId)
  expanded.value = next
}

function rowParts(item: Item, common: string[]) {
  const rest = item.heading_path.slice(common.length).map(headingText)
  const leaf = rest.at(-1) ?? (common.length ? '开头概述' : '开头')
  return { parents: rest.slice(0, -1), leaf }
}

function target(source: DocumentSource) {
  return { path: `/library/${source.document_id}`, query: { h: source.heading_path, q: source.quote, from: 'chat' } }
}

/** 点击回复里的行内编号：展开来源、展开所在笔记并高亮对应的一行。 */
async function focus(n: number) {
  const source = props.sources[n - 1]
  if (!source) return
  open.value = true
  toggleDocument({ documentId: source.document_id } as Group, true)
  highlighted.value = n
  await nextTick()
  root.value?.querySelector(`[data-source="${n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

defineExpose({ focus })
</script>

<template>
  <div ref="root" class="source-cards">
    <div class="source-bar">
      <span class="source-label">来源</span>
      <button v-for="group in groups" :key="group.documentId" class="source-chip" :class="{ on: open }" type="button" :aria-expanded="open" @click="open = !open">
        <Icon name="book" :size="14" />{{ group.title }}<span class="source-chip-count">· {{ group.items.length }} 处</span>
      </button>
      <button class="source-chip toggle" type="button" :aria-expanded="open" @click="open = !open">{{ open ? '收起' : '查看全部' }}</button>
    </div>
    <div v-if="open" class="source-panel">
      <div v-for="group in groups" :key="group.documentId" class="source-doc">
        <div class="source-doc-top">
          <span class="source-doc-icon"><Icon name="book" :size="15" /></span>
          <span class="source-doc-meta">
            <span class="source-doc-title">{{ group.title }}</span>
            <span class="source-doc-sub">{{ group.common.length ? `${group.common.map(headingText).join(' › ')} · ` : '' }}引用 {{ group.items.length }} 处</span>
          </span>
          <RouterLink class="source-doc-open" :to="{ path: `/library/${group.documentId}`, query: { from: 'chat' } }">打开笔记</RouterLink>
        </div>
        <ul class="source-rows">
          <li v-for="item in shown(group)" :key="item.n">
            <RouterLink class="source-row" :class="{ hl: highlighted === item.n }" :data-source="item.n" :to="target(item)" title="打开笔记并定位到这一处">
              <span class="source-num">{{ item.n }}</span>
              <span class="source-row-main">
                <span class="source-row-path"><template v-for="(parent, index) in rowParts(item, group.common).parents" :key="index">{{ parent }}<span class="sep">›</span></template></span><span class="source-row-leaf">{{ rowParts(item, group.common).leaf }}</span>
                <span v-if="item.quote" class="source-row-quote">“{{ item.quote }}”</span>
              </span>
              <Icon name="chevron-right" :size="15" />
            </RouterLink>
          </li>
        </ul>
        <button v-if="shown(group).length < group.items.length" class="source-more" type="button" @click="toggleDocument(group, true)">展开其余 {{ group.items.length - shown(group).length }} 处</button>
        <button v-else-if="group.items.length > FOLD_AFTER + 1" class="source-more" type="button" @click="toggleDocument(group, false)">收起</button>
      </div>
    </div>
  </div>
</template>
