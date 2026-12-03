<script setup lang="ts">
/** 资料库的浮动菜单：目录行的"…"、新建下拉、文档页"…"。点外面、按 Esc、滚动时关闭。 */
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import type { MenuAnchor, MenuItem } from '../../libraryActions'
import Icon from '../Icon.vue'

const props = defineProps<{ anchor: MenuAnchor; items: MenuItem[]; align: 'left' | 'right' }>()
const emit = defineEmits<{ close: [] }>()
const el = ref<HTMLElement | null>(null)
const style = ref<Record<string, string>>({ left: '-9999px', top: '-9999px' })

function place() {
  const menu = el.value
  if (!menu) return
  const { left, right, top, bottom } = props.anchor
  const width = menu.offsetWidth
  const height = menu.offsetHeight
  let x = props.align === 'right' ? right - width : left
  x = Math.max(8, Math.min(x, innerWidth - width - 8))
  let y = bottom + 6
  if (y + height > innerHeight - 8) y = Math.max(8, top - height - 6)
  style.value = { left: `${x}px`, top: `${y}px` }
}
function onPointer(event: PointerEvent) {
  if (el.value && !el.value.contains(event.target as Node)) emit('close')
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close')
}
function onScroll(event: Event) {
  if (el.value && !el.value.contains(event.target as Node)) emit('close')
}
function choose(item: MenuItem) {
  if (item.kind !== undefined && item.kind !== 'item') return
  emit('close')
  item.onSelect()
}
function submit(item: MenuItem, event: Event) {
  if (item.kind !== 'input') return
  const value = (event.target as HTMLInputElement).value
  emit('close')
  item.onSubmit(value)
}

onMounted(async () => {
  await nextTick()
  place()
  el.value?.querySelector<HTMLInputElement>('input')?.focus()
  // 推迟到下一轮再监听，打开菜单的那次点击不会立刻把它关掉。
  setTimeout(() => {
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('scroll', onScroll, true)
  })
  document.addEventListener('keydown', onKey)
  window.addEventListener('resize', () => emit('close'), { once: true })
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', onPointer, true)
  document.removeEventListener('scroll', onScroll, true)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <Teleport to="body">
    <div ref="el" class="lib-pop" role="menu" :style="style">
      <template v-for="(item, index) in items" :key="index">
        <div v-if="item.kind === 'separator'" class="lib-menu-sep" />
        <div v-else-if="item.kind === 'label'" class="lib-menu-label">{{ item.label }}</div>
        <div v-else-if="item.kind === 'input'" class="lib-menu-input">
          <input :value="item.value ?? ''" :placeholder="item.placeholder" :maxlength="item.maxlength" :aria-label="item.placeholder" @keydown.enter.prevent="submit(item, $event)" />
        </div>
        <button v-else type="button" class="lib-menu-item" :class="{ danger: item.danger }" role="menuitem" :disabled="item.disabled" @click="choose(item)">
          <span v-if="item.icon" class="mi-ic"><Icon :name="item.icon" :size="15" /></span>
          <span>{{ item.label }}</span>
          <span v-if="item.checked" class="mi-check"><Icon name="check" :size="14" /></span>
        </button>
      </template>
    </div>
  </Teleport>
</template>
