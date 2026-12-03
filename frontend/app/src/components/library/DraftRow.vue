<script setup lang="ts">
/** 新建页还没保存时目录里的临时条目"无标题文档"，随标题输入更新（PRD D10、spec 3.6）。 */
import { library } from '../../library'
import Icon from '../Icon.vue'

defineProps<{ level: number }>()
</script>

<template>
  <div v-if="library.draft" class="lib-row active lib-row-draft" :style="{ '--depth': level }" aria-current="page">
    <span class="lib-caret-space" />
    <span class="ic"><Icon name="file" :size="15" /></span>
    <span class="label" :class="{ untitled: !library.draft.title.trim() }">{{ library.draft.title.trim() || '无标题文档' }}</span>
  </div>
</template>
