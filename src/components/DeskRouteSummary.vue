<script setup lang="ts">
import { computed } from 'vue';
import { deskSummary, showDesk } from '../composables/deskSettings';
import { useUiLanguage } from '../composables/useUiLanguage';

defineProps<{ native?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { language } = useUiLanguage();
const zh = computed(() => language.value === 'zh-CN');
</script>

<template>
  <section class="desk-summary">
    <button data-testid="open-desk-routes" @click="emit('close'); showDesk('audio')">
      {{ zh ? '桌面接线 · 设置输入和输出' : 'Cable desk · Configure inputs and outputs' }} →
    </button>
    <div v-for="(line,index) in deskSummary" :key="index">{{ line }}</div>
    <div v-if="!deskSummary.length">{{ zh ? '尚未绑定设备。请先在桌面选择接口和通道。' : 'No devices bound. Choose interfaces and channels on the desk.' }}</div>
    <p v-if="native">{{ zh ? '下方主设备为本机引擎提供音频时钟。各路信号由桌面接线控制。' : 'The primary devices below clock the native engine. The cable desk controls each signal path.' }}</p>
  </section>
</template>

<style scoped>
.desk-summary {display:grid;gap:6px;font-size:13px;color:#b9c1cf;overflow-wrap:anywhere}
.desk-summary button {padding:12px;background:#202d42;border:1px solid #507998;color:#e6f6ff;border-radius:6px;cursor:pointer;text-align:left;font-weight:600}
.desk-summary button:hover {background:#284365}
.desk-summary p {margin:6px 0 0}
</style>
