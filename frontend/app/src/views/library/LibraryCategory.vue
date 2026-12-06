<script setup lang="ts">
/** 分类页（资料库改版 PRD 5.2）：按父子关系缩进列出这个分类的全部笔记。"未分类"的地址是 /library/uncategorized。 */
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { findGroup, flatTree, library, shortTime } from '../../library'
import { categoryMenuItems, newDocument, openMenu } from '../../libraryActions'
import Icon from '../../components/Icon.vue'

const route = useRoute()
const name = computed(() => (route.path === '/library/uncategorized' ? null : String(route.params.name)))
const label = computed(() => name.value ?? '未分类')
const group = computed(() => findGroup(name.value))
const rows = computed(() => (group.value ? flatTree(group.value.docs) : []))
</script>

<template>
  <div class="lib-page">
    <div class="lib-page-inner narrow">
      <div class="lib-head">
        <div>
          <nav class="lib-page-crumbs" aria-label="位置"><RouterLink to="/library">资料库</RouterLink><span class="sep">/</span><span class="here">{{ label }}</span></nav>
          <h1 class="page-title">{{ label }}</h1>
          <p class="lead">{{ group?.docs.length ? `${group.docs.length} 篇 · 最后更新 ${shortTime(group.updatedAt)}` : library.loaded ? '这个分类下还没有笔记' : '正在加载…' }}</p>
        </div>
        <div class="lib-actions">
          <button v-if="name" class="outline" type="button" aria-label="分类操作" aria-haspopup="menu" @click="openMenu($event.currentTarget as Element, categoryMenuItems(name), { align: 'right' })"><Icon name="more" :size="16" /></button>
          <button class="solid" type="button" @click="newDocument({ category: name })"><Icon name="plus" :size="15" />在此新建</button>
        </div>
      </div>
      <div v-if="rows.length" class="lib-dir-list">
        <RouterLink v-for="row in rows" :key="row.doc.id" class="lib-dir-row" :style="{ '--depth': row.level }" :to="`/library/${row.doc.id}`">
          <span class="ic"><Icon name="file" :size="16" /></span>
          <span class="lib-doc-name">{{ row.doc.title }}</span>
          <span class="lib-time">{{ shortTime(row.doc.updated_at) }}</span>
        </RouterLink>
      </div>
      <div v-else-if="library.loaded" class="empty-state library-empty">
        <div class="empty-symbol"><Icon name="folder" :size="23" /></div><h3>这个分类下还没有笔记</h3><p>{{ group ? '写第一篇，或者从别的笔记的"移动到…"移过来。' : '可能已经改名或删除。' }}</p>
        <div class="library-empty-actions"><button class="solid" type="button" @click="newDocument({ category: name })">在此新建</button></div>
      </div>
    </div>
  </div>
</template>
