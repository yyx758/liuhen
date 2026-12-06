<script setup lang="ts">
/**
 * 搜索结果页（spec 2.5）：地址 /library/search?q=，可以刷新、前进、后退。关键词由左侧搜索框输入（已防抖）。
 * 搜索接口和结果样式沿用旧资料库页；点结果进入文档页，用 ?h=&q=&from=search 定位。
 */
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { api, type DocumentSearchGroup, type SearchHit } from '../../api'
import { headingText } from '../../documentMarkdown'
import { shortTime } from '../../library'
import Icon from '../../components/Icon.vue'

const route = useRoute()
const results = ref<DocumentSearchGroup[] | null>(null)
const error = ref('')

const q = computed(() => String(route.query.q ?? '').trim())
// 与后端限制一致：最多 5 个关键词，每个不超过 30 字。
const words = computed(() => q.value.split(/\s+/).filter(Boolean))

let request = 0
watch(q, async () => {
  const current = ++request
  error.value = ''
  results.value = null
  if (!words.value.length) return
  if (words.value.length > 5) { error.value = '一次最多 5 个关键词。'; return }
  if (words.value.some(word => word.length > 30)) { error.value = '每个关键词不能超过 30 字。'; return }
  try {
    const groups = await api.searchDocuments(words.value.join(' '))
    if (current === request) results.value = groups
  } catch (reason) {
    if (current === request) error.value = reason instanceof Error ? reason.message : '搜索失败'
  }
}, { immediate: true })

/** 把摘要切成普通文字和关键词两种片段，模板里逐段渲染，不用 v-html。 */
function highlight(text: string): { text: string; hit: boolean }[] {
  const lowered = words.value.map(word => word.toLowerCase())
  const parts: { text: string; hit: boolean }[] = []
  let rest = text
  while (rest) {
    let best = -1
    let length = 0
    for (const word of lowered) {
      const position = rest.toLowerCase().indexOf(word)
      if (position >= 0 && (best < 0 || position < best || position === best && word.length > length)) { best = position; length = word.length }
    }
    if (best < 0) { parts.push({ text: rest, hit: false }); break }
    if (best > 0) parts.push({ text: rest.slice(0, best), hit: false })
    parts.push({ text: rest.slice(best, best + length), hit: true })
    rest = rest.slice(best + length)
  }
  return parts
}
function hitLink(hit: SearchHit) {
  return { path: `/library/${hit.document_id}`, query: { h: hit.heading_path, q: hit.matched_queries[0] ?? '', from: 'search' } }
}
</script>

<template>
  <div class="lib-page">
    <div class="lib-page-inner narrow">
      <div class="lib-head">
        <div>
          <nav class="lib-page-crumbs" aria-label="位置"><RouterLink to="/library">资料库</RouterLink><span class="sep">/</span><span class="here">搜索</span></nav>
          <h1 class="page-title">「{{ q }}」</h1>
          <p class="lead">{{ results ? `${results.length} 篇笔记包含这些关键词` : error ? '' : '正在搜索…' }}</p>
        </div>
      </div>
      <p class="library-hint">这是精确关键词搜索，可以用空格分开多个词；记不清原话时，可以在对话里让小记帮你找。</p>
      <p v-if="error" class="library-search-error" role="alert">{{ error }}</p>
      <div v-if="results" class="library-results">
        <div v-for="group in results" :key="group.document.id" class="search-group">
          <RouterLink class="search-doc" :to="`/library/${group.document.id}`"><span v-if="group.document.category" class="tag blue"><Icon name="folder" :size="13" />{{ group.document.category }}</span><b>{{ group.document.title }}</b><span class="tiny">最后更新 · {{ shortTime(group.document.updated_at) }}</span></RouterLink>
          <RouterLink v-for="hit in group.hits" :key="hit.chunk_id" class="search-hit" :to="hitLink(hit)">
            <span v-if="hit.heading_path.length" class="search-hit-path">{{ hit.heading_path.map(headingText).join(' > ') }}</span>
            <span class="search-hit-snippet"><template v-for="(part, index) in highlight(hit.snippet)" :key="index"><mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
          </RouterLink>
        </div>
        <div v-if="!results.length" class="empty-state"><h3>没有包含这些关键词的笔记</h3><p>换个说法试试，或者在对话里问小记。</p></div>
      </div>
    </div>
  </div>
</template>
