<script setup lang="ts">
/**
 * 资料库左侧目录（资料库改版 PRD 5.3、spec 2.4）：分类 → 顶层笔记 → 子笔记。
 * 折叠状态、收起目录只记在本浏览器（library.ts 的 libraryUi）。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { icpRecord, policeRecord } from '../../filing'
import { ancestors, categoryGroups, categoryKey, categoryPath, library, libraryUi, loadTree, saveUi, topLevel } from '../../library'
import { categoryMenuItems, importFiles, libraryDialogs, newCategoryMenuItems, newDocument, openMenu } from '../../libraryActions'
import Icon from '../Icon.vue'
import DraftRow from './DraftRow.vue'
import TreeNode from './TreeNode.vue'

const emit = defineEmits<{ collapse: [] }>()
const route = useRoute()
const router = useRouter()
const fileInput = ref<HTMLInputElement | null>(null)
const query = ref('')

/** 当前页面所在的分类：分类页取地址里的分类，文档页取这篇笔记的分类；首页、搜索页没有。 */
const currentCategory = computed<{ name: string | null } | null>(() => {
  if (route.path === '/library/uncategorized') return { name: null }
  if (route.path.startsWith('/library/category/')) return { name: String(route.params.name) }
  if (route.params.id === 'new') return library.draft ? { name: library.draft.category } : null
  const doc = route.params.id ? library.items.get(Number(route.params.id)) : undefined
  return doc ? { name: doc.category } : null
})
const onCategoryPage = (name: string | null) => route.path === categoryPath(name)

function toggleCategory(name: string | null) {
  const key = categoryKey(name)
  if (libraryUi.collapsedCategories[key]) delete libraryUi.collapsedCategories[key]
  else libraryUi.collapsedCategories[key] = true
  saveUi()
}

// 打开一篇笔记时展开它所在的分类和全部祖先，让当前笔记在目录里可见。
watch(() => [route.params.id, library.loaded] as const, ([id]) => {
  const doc = id ? library.items.get(Number(id)) : undefined
  if (!doc) return
  let changed = Boolean(libraryUi.collapsedCategories[categoryKey(doc.category)])
  delete libraryUi.collapsedCategories[categoryKey(doc.category)]
  for (const parent of ancestors(doc.id)) {
    if (libraryUi.collapsedDocs[parent.id]) { changed = true; delete libraryUi.collapsedDocs[parent.id] }
  }
  if (changed) saveUi()
}, { immediate: true })

// 新建页的临时条目所在的分类、父笔记展开；它的分类在目录里还没有时单独显示一组。
watch(() => library.draft && [library.draft.parentId, library.draft.category] as const, value => {
  if (!value) return
  const [parentId, category] = value
  const parent = parentId !== null ? library.items.get(parentId) : undefined
  delete libraryUi.collapsedCategories[categoryKey(parent ? parent.category : category)]
  if (parent) for (const doc of [...ancestors(parent.id), parent]) delete libraryUi.collapsedDocs[doc.id]
}, { immediate: true })
const draftAlone = computed(() => {
  const draft = library.draft
  return Boolean(draft && draft.parentId === null && !categoryGroups.value.some(group => group.name === draft.category))
})

// ---------- 搜索 ----------
// 第一次输入时进入搜索页（push，可以后退），之后的输入 replace；清空时回到进入搜索前的页面。

let searchTimer: ReturnType<typeof setTimeout> | undefined
let beforeSearch = '/library'
watch(() => route.fullPath, () => {
  query.value = route.path === '/library/search' ? String(route.query.q ?? '') : ''
}, { immediate: true })
function onSearchInput() {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(search, 300)
}
function search() {
  const q = query.value.trim()
  const onSearch = route.path === '/library/search'
  if (!q) {
    if (onSearch) void router.replace(beforeSearch)
    return
  }
  if (onSearch) void router.replace({ path: '/library/search', query: { q } })
  else {
    beforeSearch = route.fullPath
    void router.push({ path: '/library/search', query: { q } })
  }
}
function searchNow() {
  clearTimeout(searchTimer)
  search()
}
function clearSearch() {
  query.value = ''
  searchNow()
}
onUnmounted(() => clearTimeout(searchTimer))

// ---------- 新建与导入 ----------

function newHere() {
  newDocument({ category: currentCategory.value?.name ?? null })
}
function newMenu(event: MouseEvent) {
  const anchor = event.currentTarget as Element
  openMenu(anchor, [
    { label: '新建笔记', icon: 'plus', onSelect: newHere },
    // 选中后菜单先关闭，下一轮再在同一位置打开输入框（同一位置的菜单不会重新挂载、不会聚焦输入框）
    { label: '新建分类…', icon: 'folder', onSelect: () => { setTimeout(() => openMenu(anchor, newCategoryMenuItems(), { align: 'right' })) } },
    { label: libraryDialogs.importing ? '导入中…' : '导入 .md', icon: 'up', disabled: libraryDialogs.importing, onSelect: () => fileInput.value?.click() },
  ], { align: 'right' })
}
function onFiles(event: Event) {
  const element = event.target as HTMLInputElement
  const files = Array.from(element.files || [])
  element.value = ''
  void importFiles(files, currentCategory.value?.name ?? null)
}
function categoryMenu(target: Element | MouseEvent, name: string | null) {
  openMenu(target, categoryMenuItems(name), { owner: `cat-${categoryKey(name)}` })
}
</script>

<template>
  <aside class="lib-sidebar" aria-label="资料库目录">
    <div class="lib-side-head">
      <RouterLink to="/library" class="lib-home-btn" :class="{ on: route.path === '/library' }">
        <span class="lib-badge"><Icon name="book" :size="15" /></span>
        <span><b>资料库</b><small>{{ library.loaded ? `${library.items.size} 篇笔记` : '加载中…' }}</small></span>
      </RouterLink>
      <button type="button" class="lib-icon-btn" title="收起目录（Ctrl+\）" aria-label="收起目录" @click="emit('collapse')"><Icon name="chevrons-left" :size="16" /></button>
    </div>
    <label class="lib-search">
      <Icon name="search" :size="15" />
      <input v-model="query" placeholder="搜索笔记" aria-label="搜索笔记" maxlength="160" @input="onSearchInput" @keydown.enter.prevent="searchNow" @keydown.esc="clearSearch" />
      <button v-if="query" type="button" class="lib-icon-btn" aria-label="清空搜索" @click.prevent="clearSearch"><Icon name="x" :size="13" /></button>
    </label>
    <div class="lib-new">
      <button type="button" class="main" @click="newHere"><Icon name="plus" :size="15" />新建笔记</button>
      <button type="button" class="more" aria-label="更多新建方式" aria-haspopup="menu" @click="newMenu"><Icon name="chevron-down" :size="14" /></button>
      <input ref="fileInput" type="file" multiple hidden accept=".md,.markdown,text/markdown,image/png,image/jpeg,image/gif,image/webp" @change="onFiles" />
    </div>

    <nav class="lib-tree" aria-label="分类与笔记">
      <template v-for="group in categoryGroups" :key="categoryKey(group.name)">
        <div
          class="lib-row lib-row-cat"
          :class="{ active: onCategoryPage(group.name), collapsed: libraryUi.collapsedCategories[categoryKey(group.name)], 'menu-open': libraryDialogs.menu?.owner === `cat-${categoryKey(group.name)}` }"
          @click="router.push(categoryPath(group.name))"
          @contextmenu.prevent="categoryMenu($event, group.name)"
        >
          <button type="button" class="lib-caret" :aria-label="libraryUi.collapsedCategories[categoryKey(group.name)] ? '展开分类' : '收起分类'" @click.stop="toggleCategory(group.name)"><Icon name="chevron-down" :size="14" /></button>
          <span class="ic"><Icon name="folder" :size="15" /></span>
          <RouterLink class="label" :to="categoryPath(group.name)" @click.stop>{{ group.name ?? '未分类' }}</RouterLink>
          <span class="count">{{ group.docs.length }}</span>
          <span class="lib-row-actions">
            <button type="button" class="lib-row-btn" title="在此新建" @click.stop="newDocument({ category: group.name })"><Icon name="plus" :size="14" /></button>
            <button type="button" class="lib-row-btn" title="更多" aria-haspopup="menu" @click.stop="categoryMenu($event.currentTarget as Element, group.name)"><Icon name="more" :size="14" /></button>
          </span>
        </div>
        <template v-if="!libraryUi.collapsedCategories[categoryKey(group.name)]">
          <TreeNode v-for="doc in topLevel(group.docs)" :key="doc.id" :doc="doc" :level="1" />
          <DraftRow v-if="library.draft && library.draft.parentId === null && library.draft.category === group.name" :level="1" />
        </template>
      </template>
      <template v-if="draftAlone">
        <div class="lib-row lib-row-cat"><span class="lib-caret-space" /><span class="ic"><Icon name="folder" :size="15" /></span><span class="label">{{ library.draft?.category ?? '未分类' }}</span></div>
        <DraftRow :level="1" />
      </template>
      <div v-if="library.error" class="lib-tree-empty" role="alert">{{ library.error }}<br /><button type="button" class="text-btn" @click="loadTree(true)">重试</button></div>
      <div v-else-if="library.loaded && !library.items.size" class="lib-tree-empty">还没有笔记。<br />点上面的"新建笔记"写第一篇。</div>
    </nav>

    <div class="lib-side-foot">
      在对话中提问时，相关笔记片段会发送给 AI 模型服务。
      <div v-if="icpRecord || policeRecord" class="filing">
        <a v-if="icpRecord" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{{ icpRecord }}</a>
        <a v-if="policeRecord" href="https://beian.mps.gov.cn/" target="_blank" rel="noopener noreferrer">{{ policeRecord }}</a>
      </div>
    </div>
  </aside>
</template>
