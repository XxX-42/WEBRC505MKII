<template>
  <div v-if="signal?.inputLabel" class="capture-meter">
    <span>{{ signal.inputLabel }} · {{ language === 'zh-CN' ? '所选输入' : 'Selected input' }}</span>
    <meter min="0" max="1" :value="signal.meter ?? 0" :aria-label="signal.inputLabel" />
    <button v-if="signal.muted !== undefined" type="button" :disabled="busy || !signal.canMute"
      :aria-pressed="signal.muted" @click="toggle">
      {{ language === 'zh-CN' ? (signal.muted ? '取消静音' : '静音') : (signal.muted ? 'Unmute' : 'Mute') }}
    </button>
    <span v-if="error" role="alert">{{ error }}</span>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { AudioEngine } from '../audio/AudioEngine';
import { useUiLanguage } from '../composables/useUiLanguage';

const { language } = useUiLanguage();
const engine = AudioEngine.getInstance();
const signal = shallowRef(engine.getMixerSignal?.('INPUT'));
const busy = ref(false);
const error = ref('');
const refresh = () => { signal.value = engine.getMixerSignal?.('INPUT'); };
let timer: number;
onMounted(() => { timer = window.setInterval(refresh, 125); });
onUnmounted(() => window.clearInterval(timer));
async function toggle() {
  const current = engine.getMixerSignal('INPUT');
  if (busy.value || !current.canMute || current.source !== signal.value?.source) return;
  busy.value = true;
  error.value = '';
  try { await engine.setMixerInputMute(!current.muted); }
  catch (cause) { error.value = String(cause); }
  finally { busy.value = false; refresh(); }
}
</script>

<style scoped>
.capture-meter { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
meter { flex: 1; }
button { background: #222; color: inherit; border: 1px solid #666; padding: 5px 12px; }
</style>
