<script setup lang="ts">
/** 资料库首页（资料库改版 PRD 5.1）：最近编辑 + 按分类分组的卡片。数据全部来自 library.ts。 */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { categoryGroups, categoryKey, categoryPath, library, libraryUi, recent, saveUi, shortTime, sortByUpdated } from '../../library'
import { importFiles, libraryDialogs, newCategoryMenuItems, newDocument, openMenu } from '../../libraryActions'
import Icon from '../../components/Icon.vue'

const recentDocs = computed(() => recent(6))

function toggleRecent() {
  libraryUi.recentCollapsed = !libraryUi.recentCollapsed
  saveUi()
}
function onFiles(event: Event) {
  const element = event.target as HTMLInputElement
  const files = Array.from(element.files || [])
  element.value = ''
  void importFiles(files)
}
</script>

<template>
  <div class="lib-page">
    <div class="lib-page-inner">
      <div class="lib-head">
        <div><div class="page-kicker"><span class="dot" /> KNOWLEDGE SPACE</div><h1 class="page-title">资料库</h1><p class="lead">把有用的内容放在一起，随时回来看一看。</p></div>
        <div class="lib-actions">
          <label class="outline import-btn" :class="{ disabled: libraryDialogs.importing }"><Icon name="up" :size="15" />{{ libraryDialogs.importing ? '导入中…' : '导入 .md' }}<input type="file" multiple hidden :disabled="libraryDialogs.importing" accept=".md,.markdown,text/markdown,image/png,image/jpeg,image/gif,image/webp" @change="onFiles" /></label>
          <button class="solid" type="button" @click="newDocument()"><Icon name="plus" :size="15" />新建笔记</button>
        </div>
      </div>

      <p v-if="!library.loaded && library.loading" class="tiny">正在加载…</p>

      <template v-else>
        <section v-if="library.items.size" class="lib-recent" :class="{ collapsed: libraryUi.recentCollapsed }">
          <div class="lib-recent-head">
            <span>最近编辑</span>
            <button type="button" class="text-btn" :aria-expanded="!libraryUi.recentCollapsed" @click="toggleRecent">{{ libraryUi.recentCollapsed ? '展开' : '收起' }}<span class="lib-chev" :class="{ up: !libraryUi.recentCollapsed }"><Icon name="chevron-down" :size="14" /></span></button>
          </div>
          <div v-if="!libraryUi.recentCollapsed" class="lib-recent-grid">
            <RouterLink v-for="doc in recentDocs" :key="doc.id" class="lib-tile" :to="`/library/${doc.id}`">
              <span class="lib-tile-ic"><Icon name="file" :size="16" /></span>
              <span class="lib-tile-text"><span>{{ doc.title }}</span><small>{{ doc.category ?? '未分类' }} · {{ shortTime(doc.updated_at) }}</small></span>
            </RouterLink>
          </div>
        </section>

        <div class="lib-section-head">
          <h2 class="lib-section-title">我的分类 <small>{{ categoryGroups.length }} 个</small></h2>
          <button type="button" class="lib-title-action" aria-haspopup="menu" @click="openMenu($event.currentTarget as Element, newCategoryMenuItems())"><Icon name="plus" :size="13" />新建分类</button>
        </div>
        <!-- 没有笔记时也显示"我的分类"和"新建分类"，下面放空状态 -->
        <div v-if="library.loaded && !library.items.size && !categoryGroups.length" class="empty-state library-empty">
          <div class="empty-symbol"><Icon name="book" :size="23" /></div><h3>还没有笔记</h3><p>写一篇，或者导入一个 .md 文件（可同时选择它引用的图片）；也可以先新建一个分类。</p>
          <div class="library-empty-actions"><button class="solid" type="button" @click="newDocument()">新建笔记</button></div>
        </div>
        <div v-else class="lib-cat-grid">
          <article v-for="group in categoryGroups" :key="categoryKey(group.name)" class="lib-cat-card">
            <div class="lib-cat-head">
              <RouterLink class="lib-cat-title" :to="categoryPath(group.name)">
                <span class="lib-cat-badge"><Icon name="folder" :size="16" /></span>
                <span class="lib-cat-name">{{ group.name ?? '未分类' }}</span>
              </RouterLink>
              <span class="lib-cat-count">{{ group.docs.length }} 篇</span>
              <button type="button" class="lib-icon-btn lib-cat-add" :title="`在「${group.name ?? '未分类'}」新建`" :aria-label="`在「${group.name ?? '未分类'}」新建`" @click="newDocument({ category: group.name })"><Icon name="plus" :size="15" /></button>
            </div>
            <p v-if="!group.docs.length" class="lib-cat-empty">还没有笔记</p>
            <ul v-else class="lib-cat-docs">
              <li v-for="doc in sortByUpdated(group.docs).slice(0, 3)" :key="doc.id">
                <RouterLink :to="`/library/${doc.id}`"><span class="lib-doc-name">{{ doc.title }}</span><span class="lib-time">{{ shortTime(doc.updated_at) }}</span></RouterLink>
              </li>
            </ul>
            <RouterLink v-if="group.docs.length > 3" class="lib-more-link" :to="categoryPath(group.name)">查看全部 {{ group.docs.length }} 篇<Icon name="chevron-right" :size="13" /></RouterLink>
          </article>
        </div>
      </template>

      <p class="library-privacy">在对话中提问时，相关笔记片段会发送给 AI 模型服务。</p>
    </div>
  </div>
</template>
