<script setup lang="ts">
/**
 * 助手回复：Markdown 正文 + 行内引用编号 + 来源。
 * cited 是后端 cite_answer 给出的显示版本（引用处带 ⟦N⟧ 占位）；没有它的旧消息按 text 渲染，不显示编号。
 * 悬停编号显示出处，点击编号展开来源并高亮对应的一行。
 */
import { computed, ref } from 'vue'
import type { DocumentSource } from '../api'
import { headingText } from '../documentMarkdown'
import { renderCited, renderMarkdown } from '../markdown'
import Icon from './Icon.vue'
import SourceCards from './SourceCards.vue'

const props = defineProps<{ text: string; cited?: string; sources: DocumentSource[] }>()

const POP_WIDTH = 300
const html = computed(() => (props.cited && props.sources.length ? renderCited(props.cited) : renderMarkdown(props.text)))
const root = ref<HTMLElement | null>(null)
const cards = ref<InstanceType<typeof SourceCards> | null>(null)
const pop = ref<{ source: DocumentSource; left: number; top: number } | null>(null)

/** 事件目标所在的编号按钮及其序号；序号没有对应的来源时忽略。 */
function citeAt(event: Event): { element: HTMLElement; n: number } | null {
  const element = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-cite]')
  const n = Number(element?.dataset.cite)
  return element && props.sources[n - 1] ? { element, n } : null
}

function showPop(event: Event) {
  const cite = citeAt(event)
  if (!cite || !root.value) return
  const box = root.value.getBoundingClientRect()
  const rect = cite.element.getBoundingClientRect()
  pop.value = {
    source: props.sources[cite.n - 1]!,
    left: Math.max(0, Math.min(rect.left - box.left - 10, box.width - POP_WIDTH)),
    top: rect.bottom - box.top + 8,
  }
}

function hidePop(event: Event) { if (citeAt(event)) pop.value = null }

function openCite(event: Event) {
  const cite = citeAt(event)
  if (!cite) return
  pop.value = null
  void cards.value?.focus(cite.n)
}
</script>

<template>
  <div ref="root" class="assistant-answer">
    <div class="bubble markdown-content" v-html="html" @click="openCite" @keydown.enter.prevent="openCite" @mouseover="showPop" @mouseout="hidePop" @focusin="showPop" @focusout="hidePop" />
    <SourceCards v-if="sources.length" ref="cards" :sources="sources" />
    <div v-if="pop" class="cite-pop" role="tooltip" :style="{ left: `${pop.left}px`, top: `${pop.top}px`, width: `${POP_WIDTH}px` }">
      <div class="cite-pop-title"><Icon name="book" :size="14" />{{ pop.source.title }}</div>
      <div v-if="pop.source.heading_path.length" class="cite-pop-path">{{ pop.source.heading_path.map(headingText).join(' › ') }}</div>
      <div v-if="pop.source.quote" class="cite-pop-quote">“{{ pop.source.quote }}”</div>
      <div class="cite-pop-hint">点击编号查看来源</div>
    </div>
  </div>
</template>
