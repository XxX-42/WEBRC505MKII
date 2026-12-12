<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { midiSyncConfig, sameMidiSyncConfig, type MidiSyncConfig, type MidiSyncService, type MidiSyncState } from '../audio/MidiSync';
import { useUiLanguage } from '../composables/useUiLanguage';

const props = defineProps<{ mode: 'native' | 'browser'; service: MidiSyncService }>();
const emit = defineEmits<{ close: [] }>();
const { language } = useUiLanguage();
const label = (en: string, zh: string) => language.value === 'zh-CN' ? zh : en;
const dialog = ref<HTMLDialogElement>();
const live = shallowRef<MidiSyncState>();
const baseline = shallowRef<MidiSyncState>();
const draft = ref<MidiSyncConfig>();
const saving = ref(false);
const reading = ref(false);
const readError = ref('');
const writeError = ref('');
const dirty = computed(() => !!draft.value && !!baseline.value && !sameMidiSyncConfig(draft.value, baseline.value));
const conflict = computed(() => !!baseline.value && !!live.value && (
  !sameMidiSyncConfig(baseline.value, live.value) || baseline.value.hostIncarnationId !== live.value.hostIncarnationId
  || baseline.value.revision !== live.value.revision));
const input = computed(() => live.value?.inputs.find(port => port.id === draft.value?.inputId));
const output = computed(() => live.value?.outputs.find(port => port.id === draft.value?.outputId));
const invalid = computed(() => {
  if (draft.value?.receive && !input.value) return label('Choose an available MIDI input.', '请先选择可用的 MIDI 输入端口。');
  if (draft.value?.send && !output.value) return label('Choose an available MIDI output.', '请先选择可用的 MIDI 输出端口。');
  if (draft.value?.receive && draft.value.send && input.value?.name && input.value.name === output.value?.name) {
    return label('Choose different devices to avoid MIDI feedback.', '请使用不同的收发设备，避免 MIDI 回送。');
  }
  return '';
});
// A blocked output (e.g. another tab held it) can be explicitly reclaimed
// even when the selected port and switches have not changed.
const retryRoute = computed(() => !!live.value?.error && !dirty.value && (
  (live.value.send && !live.value.transmitting) || (live.value.receive && !live.value.receiving)));
const canApply = computed(() => (dirty.value || retryRoute.value) && !saving.value && !conflict.value && !readError.value && !invalid.value);
const clock = computed(() => live.value && ({
  off: label('Internal', '内部时钟'),
  waiting: label('Waiting for clock', '等待外部时钟'),
  locked: label('Locked', '已锁定'),
  hold: label('Clock lost · holding tempo', '外部时钟中断 · 保持速度'),
  relocking: label('Relocking', '重新对齐中'),
})[live.value.clock]);

let poll: ReturnType<typeof setInterval>;
let generation = 0;
function resetDraft() {
  baseline.value = live.value;
  draft.value = live.value && midiSyncConfig(live.value);
  writeError.value = '';
}

async function refresh(retry = false) {
  if (reading.value || saving.value) return;
  const id = ++generation;
  reading.value = true;
  try {
    if (retry) await props.service.requestAccess?.();
    if (id !== generation) return;
    const next = await props.service.read();
    if (id !== generation) return;
    live.value = next;
    readError.value = '';
    if (!dirty.value || (draft.value && sameMidiSyncConfig(draft.value, next))) resetDraft();
  } catch (error) {
    if (id === generation) readError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (id === generation) reading.value = false;
  }
}

async function apply() {
  if (!canApply.value || !draft.value) return;
  // A slower read started before this write must never restore the old route.
  const id = ++generation;
  saving.value = true;
  reading.value = false;
  writeError.value = '';
  try {
    const next = await props.service.configure(midiSyncConfig(draft.value), baseline.value);
    if (id !== generation) return;
    live.value = next;
    resetDraft();
  } catch (error) {
    if (id !== generation) return;
    writeError.value = error instanceof Error ? error.message : String(error);
    saving.value = false;
    // A timeout has an unknown outcome. Read back without replaying the write.
    readError.value = label('Checking the active route…', '正在核对当前路由…');
    await refresh();
  } finally {
    if (id === generation) saving.value = false;
  }
}

watch(() => props.service, () => {
  ++generation;
  live.value = undefined;
  saving.value = reading.value = false;
  resetDraft();
  void refresh();
});
onMounted(() => {
  dialog.value?.showModal();
  void refresh();
  poll = setInterval(() => {
    if (!readError.value) void refresh();
  }, 1000);
});
onBeforeUnmount(() => {
  ++generation;
  clearInterval(poll);
  dialog.value?.close();
});
</script>

<template>
  <dialog ref="dialog" class="midi-settings" aria-labelledby="midi-title" data-testid="midi-sync"
    @keydown.stop @cancel.prevent="emit('close')">
    <header>
      <h2 id="midi-title">{{ label('MIDI sync', 'MIDI 同步') }}</h2>
      <span>{{ mode.toUpperCase() }}</span>
      <button type="button" @click="emit('close')">{{ label('Close', '关闭') }}</button>
    </header>
    <template v-if="live && draft">
      <div v-if="!readError" class="status" data-testid="midi-live">
        <strong>{{ clock }} <template v-if="live.bpm != null">· {{ live.bpm.toFixed(2) }} BPM</template></strong>
        <span :class="{ active: live.receiving }">IN {{ live.receiving ? 'ON' : 'OFF' }}</span>
        <span :class="{ active: live.transmitting }">OUT {{ live.transmitting ? 'ON' : 'OFF' }}</span>
      </div>
      <div class="routes">
        <fieldset :disabled="saving">
          <legend>{{ label('Input', '输入') }}</legend>
          <select v-model="draft.inputId" aria-label="MIDI IN" data-testid="midi-input" @change="draft.receive = false">
            <option value="">{{ label('Select input', '选择输入端口') }}</option>
            <option v-if="draft.inputId && !input" :value="draft.inputId" disabled>{{ label('Offline', '离线') }} · {{ draft.inputId }}</option>
            <option v-for="port in live.inputs" :key="port.id" :value="port.id">{{ port.name || port.id }}</option>
          </select>
          <label>
            <input v-model="draft.receive" type="checkbox" data-testid="midi-receive" :disabled="!input && !draft.receive">
            {{ label('Follow external clock', '跟随外部时钟') }}
          </label>
          <label for="midi-start">MIDI START / STOP</label>
          <select id="midi-start" v-model="draft.startMode" :disabled="!draft.receive">
            <option value="off">{{ label('Ignore · clock only', '忽略起停 · 仅跟随时钟') }}</option>
            <option value="rhythm">{{ label('Rhythm only', '仅节奏') }}</option>
            <option value="all">{{ label('Rhythm + participating tracks', '节奏与参与同步的轨道') }}</option>
          </select>
          <p v-if="live.pulsesIn != null">CLK {{ live.pulsesIn }} · START {{ live.startsIn ?? '—' }} · STOP {{ live.stopsIn ?? '—' }}</p>
        </fieldset>
        <fieldset :disabled="saving">
          <legend>{{ label('Output', '输出') }}</legend>
          <select v-model="draft.outputId" aria-label="MIDI OUT" data-testid="midi-output" @change="draft.send = false">
            <option value="">{{ label('Select output', '选择输出端口') }}</option>
            <option v-if="draft.outputId && !output" :value="draft.outputId" disabled>{{ label('Offline', '离线') }} · {{ draft.outputId }}</option>
            <option v-for="port in live.outputs" :key="port.id" :value="port.id">{{ port.name || port.id }}</option>
          </select>
          <label>
            <input v-model="draft.send" type="checkbox" data-testid="midi-send" :disabled="!output && !draft.send">
            {{ label('Send clock and Start/Stop', '发送时钟与起停指令') }}
          </label>
          <p>{{ label('Changing ports turns sending off until you enable it again and apply.', '更换端口后需重新勾选发送并应用。') }}</p>
          <p v-if="live.pulsesOut != null">CLK {{ live.pulsesOut }} · START {{ live.startsOut ?? '—' }} · STOP {{ live.stopsOut ?? '—' }}</p>
        </fieldset>
      </div>
    </template>
    <p v-else-if="!readError" role="status">{{ label('Reading MIDI ports…', '正在读取 MIDI 端口…') }}</p>
    <p v-if="readError || writeError || live?.error" role="alert">{{ readError || writeError || live?.error }}</p>
    <p v-if="conflict" role="alert">{{ label('MIDI settings changed elsewhere. Reload before editing.', '其他页面或宿主已更改 MIDI 设置，请重新载入。') }}</p>
    <p v-else-if="invalid" role="alert">{{ invalid }}</p>
    <footer>
      <button v-if="readError || (live?.error && service.requestAccess && !live.inputs.length && !live.outputs.length)"
        type="button" :disabled="reading || saving" @click="refresh(true)">{{ label('Retry', '重试') }}</button>
      <button v-if="dirty || conflict" type="button" :disabled="saving" @click="resetDraft">{{ label('Reload settings', '重新载入') }}</button>
      <button type="button" data-testid="midi-apply" :disabled="!canApply" @click="apply">
        {{ saving ? label('Applying…', '应用中…') : retryRoute ? label('Retry route', '重试收发') : label('Apply', '应用') }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.midi-settings { margin: auto; width: min(620px, 95vw); max-height: 92dvh; overflow: auto; padding: 20px; color-scheme: dark; color: #edf3f9; background: #1c2129; border: 1px solid #687281; border-radius: 12px; font: 14px/1.5 system-ui, sans-serif; }
.midi-settings::backdrop { background: #000a; }
header, footer, .status, label { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
h2 { font-size: 20px; margin: 0; }
header span, p { color: #b4c1d1; font-size: 13px; overflow-wrap: anywhere; }
.status { margin: 16px 0; background: #10151a; padding: 10px 12px; font: 13px/1.5 monospace; border-radius: 5px; }
strong { margin-right: auto; }
.active { color: #89e8c0; }
.routes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr)); gap: 14px; }
fieldset { display: grid; align-content: start; min-width: 0; gap: 10px; padding: 14px; border: 1px solid #495261; border-radius: 8px; }
legend { padding: 0 5px; font-weight: 600; }
select, button { min-width: 0; background: #303946; color: inherit; border: 1px solid #687281; border-radius: 5px; padding: 8px 10px; cursor: pointer; }
select { width: 100%; }
input { accent-color: #77caf9; }
:disabled:not(fieldset) { opacity: 0.55; cursor: default; }
button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid #8ad2fc; outline-offset: 2px; }
header button, footer button:last-child { margin-left: auto; }
footer { margin-top: 16px; }
footer button:last-child { background: #8ad2fc; color: #111b25; font-weight: 700; padding-inline: 22px; }
[role="alert"] { color: #ffbf8d; margin-top: 12px; }
</style>
