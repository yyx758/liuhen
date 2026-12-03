<script setup lang="ts">
/** 离开编辑中的笔记但修改没保存成功时的确认（PRD D9、spec 3.2）。版本冲突、已删除时没有"重试保存"。 */
import { onMounted, onUnmounted } from 'vue'
import type { LeaveChoice, SaveStatus } from '../../useAutosave'


const props = defineProps<{ status: SaveStatus; message: string; uploading: boolean }>()
const emit = defineEmits<{ choose: [choice: LeaveChoice] }>()

const canRetry = () => props.status !== 'conflict' && props.status !== 'deleted'
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('choose', 'stay')
}
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="overlay" @click.self="emit('choose', 'stay')">
    <section class="modal" role="alertdialog" aria-modal="true" aria-labelledby="leave-title">
      <div class="modal-head"><div><h2 id="leave-title">修改还没有保存</h2>
        <p v-if="uploading">还有图片在上传，现在离开会丢掉这些图片和之后的修改。</p>
        <p v-else-if="status === 'conflict'">这篇笔记已在别处修改，你最近的修改没有保存。可以先回去复制自己的内容。</p>
        <p v-else-if="status === 'deleted'">这篇笔记已在别处删除，你最近的修改没有保存。可以先回去复制自己的内容。</p>
        <p v-else>最近的修改没有保存成功{{ message ? `：${message.replace(/[。.]$/, '')}` : '' }}。</p>
      </div></div>
      <div class="modal-actions">
        <button type="button" class="outline danger-text" @click="emit('choose', 'discard')">放弃修改</button>
        <button v-if="canRetry()" type="button" class="outline" @click="emit('choose', 'retry')">重试保存</button>
        <button type="button" class="solid" @click="emit('choose', 'stay')">继续编辑</button>
      </div>
    </section>
  </div>
</template>
