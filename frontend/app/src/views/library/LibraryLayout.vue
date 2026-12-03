<script setup lang="ts">
/**
 * 资料库工作区（资料库改版 PRD 5.3、spec 2.2）：左侧目录 + 右侧主区（首页 / 分类页 / 搜索页 / 文档页）。
 * 菜单、"移动到…"由这里统一渲染，状态在 libraryActions.ts。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { auth } from '../../auth'
import { libraryUi, loadTree, saveUi } from '../../library'
import { closeMenu, libraryDialogs } from '../../libraryActions'
import Icon from '../../components/Icon.vue'
import LibrarySidebar from '../../components/library/LibrarySidebar.vue'
import MoveDialog from '../../components/library/MoveDialog.vue'
import PopMenu from '../../components/library/PopMenu.vue'

const route = useRoute()

// 宽屏时目录可以收起（记在本浏览器）；窄屏（≤900 px）时目录是抽屉，默认关闭，打开笔记后自动关闭。
const media = window.matchMedia('(max-width: 900px)')
const narrow = ref(media.matches)
const drawerOpen = ref(false)
const collapsed = computed(() => (narrow.value ? !drawerOpen.value : libraryUi.sidebarCollapsed))

function toggleSidebar() {
  if (narrow.value) { drawerOpen.value = !drawerOpen.value; return }
  libraryUi.sidebarCollapsed = !libraryUi.sidebarCollapsed
  saveUi()
}
function onMedia(event: MediaQueryListEvent) {
  narrow.value = event.matches
  drawerOpen.value = false
}
function onKey(event: KeyboardEvent) {
  if (event.key === '\\' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    toggleSidebar()
  }
}

watch(() => auth.user?.id, () => { void loadTree() }, { immediate: true })
watch(() => route.fullPath, () => {
  closeMenu()
  if (narrow.value) drawerOpen.value = false
})
onMounted(() => {
  media.addEventListener('change', onMedia)
  document.addEventListener('keydown', onKey)
})
onUnmounted(() => {
  media.removeEventListener('change', onMedia)
  document.removeEventListener('keydown', onKey)
  closeMenu()
})
</script>

<template>
  <div class="lib-workspace" :class="{ 'side-collapsed': collapsed, narrow }">
    <LibrarySidebar @collapse="toggleSidebar" />
    <div v-if="narrow && drawerOpen" class="lib-scrim" @click="drawerOpen = false" />
    <main class="lib-main">
      <button v-if="collapsed" type="button" class="lib-icon-btn lib-reopen" title="打开目录（Ctrl+\）" aria-label="打开目录" @click="toggleSidebar"><Icon name="sidebar" :size="16" /></button>
      <RouterView />
    </main>

    <PopMenu v-if="libraryDialogs.menu" :key="JSON.stringify(libraryDialogs.menu.anchor)" :anchor="libraryDialogs.menu.anchor" :items="libraryDialogs.menu.items" :align="libraryDialogs.menu.align" @close="closeMenu" />
    <MoveDialog v-if="libraryDialogs.move !== null" :document-id="libraryDialogs.move" @close="libraryDialogs.move = null" />
  </div>
</template>
