<template>
  <span>
    <span>{{ translated }}</span>
    <button v-if="hasUntranslatedDetail" type="button" class="original-toggle" :aria-expanded="showOriginal"
      @click="showOriginal = !showOriginal">
      {{ t(showOriginal ? 'Hide original diagnostic' : 'Show original diagnostic') }}
    </button>
    <span v-if="hasUntranslatedDetail && showOriginal" class="original-text" lang="en">{{ message }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useUiLanguage } from '../composables/useUiLanguage';

const props = defineProps<{ message: string }>();
const { language, t, feedback } = useUiLanguage();
const translated = computed(() => feedback(props.message));
const hasUntranslatedDetail = computed(() => language.value === 'zh-CN' && (
  translated.value.includes(t('Audio diagnostic received.')) || translated.value.includes('请查看原始诊断')
));
const showOriginal = ref(false);
watch(() => props.message, () => { showOriginal.value = false; });
</script>

<style scoped>
.original-toggle {
  margin-inline-start: .5em;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.original-text {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
