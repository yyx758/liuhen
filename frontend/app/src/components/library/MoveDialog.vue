<script setup lang="ts">
/**
 * "移动到…"（资料库改版 PRD D13、spec 2.7）：移到某个分类的顶层，或挂到某篇笔记下面。
 * 置灰：自己和自己的子孙（会成环）、挂上去会超过 5 层的笔记、当前所在的位置。
 * 也可以输入新分类名：分类是笔记上的文字，移过去这个分类就有了（PRD D15）。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { categoryGroups, categoryKey, depth, descendants, flatTree, height, library, MAX_DEPTH } from '../../library'
import { moveDocument } from '../../libraryActions'
import Icon from '../Icon.vue'

const props = defineProps<{ documentId: number }>()
const emit = defineEmits<{ close: [] }>()

type Target = { parentId: number } | { category: string | null }
const selected = ref<Target | null>(null)
const moving = ref(false)
/** "移到新分类"输入框；有内容时它就是选中的目标 */
const newName = ref('')
const typing = ref(false)

const doc = computed(() => library.items.get(props.documentId))
const blocked = computed(() => new Set([props.documentId, ...descendants(props.documentId).map(item => item.id)]))
// 没有"未分类"笔记时也列出"未分类"，可以把笔记移出分类。
const groups = computed(() => {
  const list = categoryGroups.value.map(group => ({ name: group.name, rows: flatTree(group.docs) }))
  return list.some(group => group.name === null) ? list : [...list, { name: null, rows: [] }]
})

function categoryDisabled(name: string | null) {
  return doc.value?.parent_id === null && doc.value.category === name
}
function noteDisabled(id: number): string | null {
  if (blocked.value.has(id)) return '不能移到自己或自己的子笔记下'
  if (doc.value?.parent_id === id) return '已经在这里'
  if (depth(id) + height(props.documentId) > MAX_DEPTH) return `子笔记最多 ${MAX_DEPTH} 层`
  return null
}
function isSelected(target: Target) {
  const current = selected.value
  if (!current) return false
  if ('parentId' in target) return 'parentId' in current && current.parentId === target.parentId
  return 'category' in current && current.category === target.category
}

function pick(target: Target) {
  typing.value = false
  selected.value = target
}
function onNewName() {
  const name = newName.value.trim()
  typing.value = Boolean(name)
  selected.value = name ? { category: name } : null
}
/** 输入的分类就是现在所在的位置时不能移动 */
const typedHere = computed(() => typing.value && categoryDisabled(newName.value.trim()))

async function confirm() {
  if (!selected.value || moving.value || typedHere.value) return
  moving.value = true
  const ok = await moveDocument(props.documentId, selected.value)
  moving.value = false
  if (ok) emit('close')
}
function onKey(event: KeyboardEvent) { if (event.key === 'Escape' && !moving.value) emit('close') }
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <section class="modal" role="dialog" aria-modal="true" aria-labelledby="move-title">
      <div class="modal-head">
        <div><h2 id="move-title">移动到…</h2><p>「{{ doc?.title }}」和它的子笔记会一起移动。</p></div>
        <button class="close-btn" type="button" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="20" /></button>
      </div>
      <label class="lib-move-new" :class="{ selected: typing }">
        <Icon name="plus" :size="15" />
        <input v-model="newName" maxlength="30" placeholder="移到新分类：输入分类名称" aria-label="新分类名称" @input="onNewName" @focus="onNewName" @keydown.enter.prevent="confirm" />
        <span v-if="typedHere" class="hint">已经在这里</span>
      </label>
      <div class="lib-move-list" role="listbox" aria-label="目标位置">
        <template v-for="group in groups" :key="categoryKey(group.name)">
          <button type="button" class="lib-move-row cat" role="option" :aria-selected="isSelected({ category: group.name })" :class="{ selected: isSelected({ category: group.name }) }" :disabled="categoryDisabled(group.name)" :title="categoryDisabled(group.name) ? '已经在这里' : '移到这个分类的顶层'" @click="pick({ category: group.name })">
            <Icon name="folder" :size="15" />{{ group.name ?? '未分类' }}
          </button>
          <button v-for="row in group.rows" :key="row.doc.id" type="button" class="lib-move-row" role="option" :style="{ '--depth': row.level + 1 }" :aria-selected="isSelected({ parentId: row.doc.id })" :class="{ selected: isSelected({ parentId: row.doc.id }) }" :disabled="Boolean(noteDisabled(row.doc.id))" :title="noteDisabled(row.doc.id) ?? '移到这篇笔记下面'" @click="pick({ parentId: row.doc.id })">
            <Icon name="file" :size="14" />{{ row.doc.title }}
          </button>
        </template>
      </div>
      <div class="modal-actions">
        <button type="button" class="outline" :disabled="moving" @click="emit('close')">取消</button>
        <button type="button" class="solid" :disabled="!selected || moving || typedHere" @click="confirm">{{ moving ? '移动中…' : '移动' }}</button>
      </div>
    </section>
  </div>
</template>
