<script setup lang="ts">
/** 左侧目录里的一篇笔记及其子笔记（递归，资料库改版 PRD 5.3）。 */
import { computed } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import type { DocumentTreeItem } from '../../api'
import { childrenOf, depth, library, libraryUi, MAX_DEPTH, saveUi } from '../../library'
import { documentMenuItems, libraryDialogs, newDocument, openMenu } from '../../libraryActions'
import Icon from '../Icon.vue'
import DraftRow from './DraftRow.vue'

defineOptions({ name: 'TreeNode' })
const props = defineProps<{ doc: DocumentTreeItem; level: number }>()
const route = useRoute()
const router = useRouter()

const path = computed(() => `/library/${props.doc.id}`)
const children = computed(() => childrenOf(props.doc.id))
const collapsed = computed(() => Boolean(libraryUi.collapsedDocs[props.doc.id]))
const active = computed(() => route.params.id === String(props.doc.id))
const owner = computed(() => `doc-${props.doc.id}`)

function toggle() {
  if (collapsed.value) delete libraryUi.collapsedDocs[props.doc.id]
  else libraryUi.collapsedDocs[props.doc.id] = true
  saveUi()
}
function menu(target: Element | MouseEvent) {
  openMenu(target, documentMenuItems(props.doc.id), { owner: owner.value })
}
</script>

<template>
  <!-- 整行可点；标题是真正的链接，按住 Ctrl 点击或中键可以在新标签页打开。 -->
  <div class="lib-row" :class="{ active, collapsed, 'menu-open': libraryDialogs.menu?.owner === owner }" :style="{ '--depth': level }" @click="router.push(path)" @contextmenu.prevent="menu($event)">
    <button v-if="children.length" type="button" class="lib-caret" :aria-label="collapsed ? '展开子笔记' : '收起子笔记'" :aria-expanded="!collapsed" @click.stop="toggle"><Icon name="chevron-down" :size="14" /></button>
    <span v-else class="lib-caret-space" />
    <span class="ic"><Icon name="file" :size="15" /></span>
    <RouterLink class="label" :to="path" :title="doc.title" @click.stop>{{ doc.title }}</RouterLink>
    <span v-if="library.saveFailed === doc.id" class="lib-save-dot" title="这篇笔记有修改没有保存成功" />
    <span class="lib-row-actions">
      <button type="button" class="lib-row-btn" :title="depth(doc.id) >= MAX_DEPTH ? `子笔记最多 ${MAX_DEPTH} 层` : '新建子笔记'" :disabled="depth(doc.id) >= MAX_DEPTH" @click.stop="newDocument({ parentId: doc.id })"><Icon name="plus" :size="14" /></button>
      <button type="button" class="lib-row-btn" title="更多" aria-haspopup="menu" @click.stop="menu($event.currentTarget as Element)"><Icon name="more" :size="14" /></button>
    </span>
  </div>
  <template v-if="!collapsed">
    <TreeNode v-for="child in children" :key="child.id" :doc="child" :level="level + 1" />
    <DraftRow v-if="library.draft?.parentId === doc.id" :level="level + 1" />
  </template>
</template>
