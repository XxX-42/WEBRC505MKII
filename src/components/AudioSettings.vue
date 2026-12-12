<template>
  <Teleport to="body">
    <Transition name="modal">
      <div v-if="isOpen" class="modal-overlay" @click="handleOverlayClick">
        <div class="modal-container" role="dialog" aria-modal="true" :aria-label="t('NATIVE AUDIO SETTINGS')" @click.stop>
          <div class="modal-header">
            <h2 class="modal-title">{{ t('NATIVE AUDIO SETTINGS') }}</h2>
            <button class="close-btn" @click="close" :aria-label="t('Close audio settings')">×</button>
          </div>

          <div class="modal-content">
            <DeskRouteSummary v-if="deskEnabled" native @close="close" />

            <div v-for="direction in directions" :key="direction.id" class="setting-row route-row">
              <div class="setting-group half">
                <label class="setting-label" :for="direction.id + '-device'">{{ t(direction.deviceLabel) }}</label>
                <select :id="direction.id + '-device'" class="device-select" :value="deviceIds[direction.id]"
                  :disabled="applying || devices[direction.id].length === 0" @change="selectDevice(direction.id, $event)">
                  <option disabled value="">{{ t('SELECT AUDIO INTERFACE') }}</option>
                  <optgroup v-for="backend in backendsFor(direction.id)" :key="backend" :label="backend">
                    <option v-for="device in devices[direction.id].filter(item => item.backend === backend)"
                      :key="device.id" :value="device.id" :disabled="!device.deviceId || device.available === false">
                      {{ device.name }}{{ device.available === false ? ' · ' + t('DRIVER TEMPORARILY UNAVAILABLE') : '' }}
                    </option>
                  </optgroup>
                </select>
              </div>
              <div class="setting-group channel-group">
                <label class="setting-label" :for="direction.id + '-channel'">{{ t(direction.channelLabel) }}</label>
                <select :id="direction.id + '-channel'" v-model="channelIds[direction.id]" class="device-select"
                  :disabled="applying || !channelOptions[direction.id].length" @change="draftEdited = true">
                  <option disabled value="">{{ t('SELECT CHANNEL') }}</option>
                  <option v-for="channel in channelOptions[direction.id]" :key="channel.id" :value="channel.id">
                    {{ channel.label }}
                  </option>
                </select>
              </div>
            </div>
            <button type="button" class="device-select refresh-devices" :disabled="loading || applying"
              @click="loadDevices(true)">{{ t('REFRESH DEVICES') }}</button>
            <small v-if="cachedDevices" class="setting-help">{{ t('Showing the last detected devices. You can prepare a route while audio reconnects.') }}</small>
            <small v-if="routeError" class="native-status-error" role="alert">{{ t(routeError) }}</small>

            <div class="setting-row">
              <div class="setting-group half">
                <label class="setting-label" for="sample-rate">{{ t('SAMPLE RATE') }}</label>
                <select id="sample-rate" v-model.number="selectedSampleRate" class="device-select" :disabled="applying || !sampleRates.length" @change="draftEdited = true">
                  <option v-for="sampleRate in sampleRates" :key="sampleRate" :value="sampleRate">
                    {{ sampleRate }} Hz
                  </option>
                </select>
                <small class="setting-help">{{ t('Changing Native sample rate requires all five tracks to be empty. Export or back up loops, clear every track, then change the rate.') }}</small>
              </div>

              <div class="setting-group half">
                <label class="setting-label" for="buffer-frames">{{ t('BUFFER') }}</label>
                <select id="buffer-frames" v-model.number="selectedBufferFrames" class="device-select" :disabled="applying" @change="draftEdited = true">
                  <option v-for="buffer in bufferOptions" :key="buffer" :value="buffer">
                    {{ buffer === 0 ? t('DRIVER DEFAULT') : t('{count} frames', { count: buffer }) }}
                  </option>
                </select>
              </div>
            </div>

            <div class="setting-group">
              <label class="setting-label" for="loop-storage-budget">{{ t('NATIVE LOOP MEMORY BUDGET') }}</label>
              <select id="loop-storage-budget" v-model.number="selectedLoopStorageBudget" class="device-select" :disabled="applying" @change="draftEdited = true">
                <option v-for="budget in loopStorageBudgets" :key="budget.bytes" :value="budget.bytes">{{ t('{size} (up to {rate} kHz / {seconds} s)', budget.caption) }}</option>
              </select>
              <small class="setting-help">{{ t('The default 768 MiB covers 300 seconds per track at 48 kHz. Choose 1.5 GiB for 96 kHz or 2.5 GiB for 192 kHz. The Native engine must allocate and touch this loop memory; available system RAM can still limit startup.') }}</small>
            </div>

            <div class="setting-group">
              <button type="button" class="device-select" data-testid="apply-native-device-settings"
                :disabled="!canApply" @click="applyDeviceSettings">
                {{ t('APPLY NATIVE AUDIO SETTINGS') }}
              </button>
              <small v-if="!confirmedHost" class="setting-help">{{ t('Reconnect Native audio to apply this route.') }}</small>
              <small v-if="configurationError" class="native-status-error" role="alert" :title="t(configurationError)">{{ t(configurationError) }}</small>
            </div>

            <CaptureInputMeter />
            <div class="setting-group monitoring-group">
              <label class="setting-label monitoring-label">
                <input
                  type="checkbox"
                  v-model="monitoringEnabled"
                  @change="handleMonitoringChange"
                  class="monitoring-checkbox"
                  :disabled="!confirmedHost || applying || !engineRunning"
                >
                <span class="checkbox-custom"></span>
                <span>{{ t('SOFTWARE MONITORING') }}</span>
              </label>
              <div class="warning-box">
                <div class="warning-icon">{{ t('WARNING') }}</div>
                <div class="warning-content">
                  <strong>{{ t('DANGER: FEEDBACK RISK') }}</strong>
                  <p>{{ t('Native monitoring is live passthrough. Use headphones only.') }}</p>
                </div>
              </div>
            </div>

            <div class="setting-group">
              <div class="native-status" :class="{ offline: !bridgeAvailable }">
                <span>{{ bridgeAvailable ? t('Native bridge connected') : t('Native bridge unavailable') }}</span>
                <span v-if="lastError" class="native-status-error" :title="t(lastError)">{{ t(lastError) }}</span>
              </div>
            </div>
          </div>

          <div class="modal-footer">
            <HardwareButton
              size="lg"
              color="white"
              :label="t('CLOSE')"
              :aria-label="t('Close audio settings')"
              @press="close"
            />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>


<script setup lang="ts">
import DeskRouteSummary from './DeskRouteSummary.vue';
import { deskEnabled, deskRefresh, deskNativeGraph } from '../composables/deskSettings';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { AudioEngine } from '../audio/AudioEngine';
import type { NativeAudioInterface, NativeAudioRouteCatalog, NativeStatus } from '../audio/NativeBridgeClient';
import { readNativeRouteCatalog, saveNativeRouteCatalog } from '../audio/nativeRouteCatalogCache';
import CaptureInputMeter from './CaptureInputMeter.vue';
import { useUiLanguage } from '../composables/useUiLanguage';
import HardwareButton from './ui/HardwareButton.vue';

type Direction = 'input' | 'output';
const directions = [
  { id: 'input', deviceLabel: 'INPUT INTERFACE', channelLabel: 'INPUT CHANNELS' },
  { id: 'output', deviceLabel: 'OUTPUT INTERFACE', channelLabel: 'OUTPUT CHANNELS' },
] as const;

const { t } = useUiLanguage();
const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();
const engine = AudioEngine.getInstance();

const isOpen = computed(() => props.modelValue);
const cachedCatalog = readNativeRouteCatalog();
const devices = reactive<Record<Direction, NativeAudioInterface[]>>({ input: cachedCatalog?.inputs ?? [], output: cachedCatalog?.outputs ?? [] });
const cachedDevices = ref(Boolean(cachedCatalog));
const draftEdited = ref(false);
const deviceIds = reactive({ input: '', output: '' });
const channelIds = reactive({ input: '', output: '' });
const selected = computed(() => ({
  input: devices.input.find(item => item.id === deviceIds.input),
  output: devices.output.find(item => item.id === deviceIds.output),
}));
const backendsFor = (direction: Direction) => [...new Set(devices[direction].map(item => item.backend))];
const selectDevice = (direction: Direction, event: Event) => {
  draftEdited.value = true;
  deviceIds[direction] = (event.target as HTMLSelectElement).value;
  channelIds[direction] = '';
  configurationError.value = '';
};

function ports(endpoint?: NativeAudioInterface) {
  if (!endpoint?.deviceId || endpoint.available === false) return [];
  const items: Array<{ id: string; first: number; count: number; label: string }> = [];
  const label = (first: number, stereo: boolean) => {
    const left = endpoint.channelNames?.[first - 1];
    const right = endpoint.channelNames?.[first];
    const name = left && stereo && right && right !== left && right !== left + '(R)' ? left + ' / ' + right : left;
    const numbers = stereo ? first + '/' + (first + 1) : String(first);
    return (name ? name + ' · ' : '') + numbers + (stereo ? ' (' + t('STEREO') + ')' : '');
  };
  for (let first = 1; first <= endpoint.channels; first += 1) {
    if (first % 2 !== 0 && first < endpoint.channels) {
      items.push({ id: first + ':2', first, count: 2, label: label(first, true) });
    }
    items.push({ id: first + ':1', first, count: 1, label: label(first, false) });
  }
  return items;
}

const channelOptions = computed(() => ({ input: ports(selected.value.input), output: ports(selected.value.output) }));
const sampleRates = computed(() => selected.value.input?.sampleRates?.filter(
  rate => selected.value.output?.sampleRates?.includes(rate)) ?? []);
const selectedSampleRate = ref(48000);
const bufferOptions = computed(() => {
  const asio = selected.value.input?.backend === 'ASIO' || selected.value.output?.backend === 'ASIO';
  const options = asio ? [0, 64, 128, 256, 512, 1024] : [64, 128, 256, 512, 1024];
  return [...new Set([...options, ...(selectedBufferFrames.value > 0 ? [selectedBufferFrames.value] : [])])].sort((a, b) => a - b);
});
const selectedBufferFrames = ref(128);
const loopStorageBudgets = [
  { bytes: 768 * 1024 * 1024, caption: { size: '768 MiB', rate: 48, seconds: 300 } },
  { bytes: 1536 * 1024 * 1024, caption: { size: '1.5 GiB', rate: 96, seconds: 300 } },
  { bytes: 2560 * 1024 * 1024, caption: { size: '2.5 GiB', rate: 192, seconds: 300 } },
];
const selectedLoopStorageBudget = ref(engine.nativeLooperStorageBudgetBytes);
const bridgeAvailable = ref(engine.isBridgeAvailable());
const engineRunning = ref(engine.getUiStatus().engineRunning);
const lastError = ref(engine.getUiStatus().lastError);
const loading = ref(false);
const applying = ref(false);
const configurationError = ref('');
const routeReadbackReady = ref(false);
const confirmedHost = computed(() => bridgeAvailable.value && routeReadbackReady.value && !cachedDevices.value);
const routeError = computed(() => {
  const { input, output } = selected.value;
  if (input?.backend === 'ASIO' && output?.backend === 'ASIO' && input.id !== output.id) {
    return 'ASIO input and output must use the same driver.';
  }
  if (input && output && !sampleRates.value.length) return 'No common sample rate for the selected interfaces.';
  return '';
});
const selectedChannels = computed(() => ({
  input: channelOptions.value.input.find(item => item.id === channelIds.input),
  output: channelOptions.value.output.find(item => item.id === channelIds.output),
}));
const canApply = computed(() => confirmedHost.value && !applying.value && !loading.value && !routeError.value &&
  !!selectedChannels.value.input && !!selectedChannels.value.output &&
  sampleRates.value.includes(selectedSampleRate.value) && bufferOptions.value.includes(selectedBufferFrames.value));

watch(sampleRates, rates => {
  if (rates.length && !rates.includes(selectedSampleRate.value)) selectedSampleRate.value = rates[0]!;
});
watch(bufferOptions, options => {
  if (!options.includes(selectedBufferFrames.value)) selectedBufferFrames.value = 128;
});

function adoptConfirmedRoute(status: NativeStatus) {
  monitoringEnabled.value = status.monitoringEnabled;
  const input = devices.input.find(item => item.deviceId === status.inputDeviceId && item.name === status.inputDeviceName);
  const output = devices.output.find(item => item.deviceId === status.outputDeviceId && item.name === status.outputDeviceName);
  deviceIds.input = input?.id ?? '';
  deviceIds.output = output?.id ?? '';
  channelIds.input = input && status.inputChannelCount ? status.inputChannel + ':' + status.inputChannelCount : '';
  channelIds.output = output && status.outputChannelCount ? status.outputChannel + ':' + status.outputChannelCount : '';
  selectedSampleRate.value = status.sampleRate || 48000;
  selectedBufferFrames.value = status.inputDeviceId ? status.requestedBufferFrames ?? (status.bufferFrames || 128) : 128;
  selectedLoopStorageBudget.value = status.nativeLooperStorageBudgetBytes || engine.nativeLooperStorageBudgetBytes;
}

async function loadDevices(preserveDraft = false) {
  if (loading.value || applying.value) return;
  loading.value = true;
  configurationError.value = '';
  routeReadbackReady.value = false;
  const installCatalog = (catalog: NativeAudioRouteCatalog) => {
    const previous = { input: selected.value.input, output: selected.value.output };
    devices.input = catalog.inputs;
    devices.output = catalog.outputs;
    cachedDevices.value = false;
    saveNativeRouteCatalog(catalog);
    for (const { id } of directions) {
      const prior = previous[id];
      if (prior && !devices[id].some(item => item.id === prior.id && item.name === prior.name && item.deviceId && item.available !== false)) {
        deviceIds[id] = '';
        channelIds[id] = '';
      }
    }
  };
  try {
    const [catalog, status] = await Promise.allSettled([
      engine.getNativeAudioRoutes().then(installCatalog), engine.getNativeAudioRouteStatus(),
    ]);
    if (catalog.status === 'rejected') cachedDevices.value = Boolean(devices.input.length || devices.output.length);
    if (status.status === 'fulfilled') {
      bridgeAvailable.value = true;
      routeReadbackReady.value = true;
      engineRunning.value = status.value.engineRunning;
      lastError.value = status.value.lastError || '';
      if (catalog.status === 'fulfilled' && (!preserveDraft || (!deviceIds.input && !deviceIds.output)) && !draftEdited.value) {
        adoptConfirmedRoute(status.value);
        if (deskEnabled && !status.value.engineRunning && deskNativeGraph.value) {
          for (const { id } of directions) {
            if (deviceIds[id]) continue;
            const candidates = deskNativeGraph.value.audioRoutes.filter(r => r.direction === id);
            const route = candidates.find(r => r.connected) ?? candidates[0];
            if (!route) continue;
            const device = devices[id].find(d => d.deviceId === route.deviceId && d.backend === route.backend);
            const channel = route.channel + ':' + route.channelCount;
            if (device && ports(device).some(p => p.id === channel)) {
              deviceIds[id] = device.id;
              channelIds[id] = channel;
            }
          }
        }
      }
    }
    const failure = status.status === 'rejected' ? status : catalog.status === 'rejected' ? catalog : null;
    if (failure) configurationError.value = failure.reason instanceof Error ? failure.reason.message : String(failure.reason);
  } finally {
    loading.value = false;
  }
}

const monitoringEnabled = ref(engine.monitoringEnabled);
let unsubscribeMonitoring: (() => void) | undefined;
const handleMonitoringChange = async () => {
  if (monitoringEnabled.value) {
    const confirmed = confirm(
      'WARNING: Enabling monitoring with speakers may cause loud feedback.\n\n' +
      'Only proceed if you are using headphones.\n\n' +
      'Continue?'
    );

    if (!confirmed) {
      monitoringEnabled.value = false;
      return;
    }
  }

  try {
    await engine.setMonitoring(monitoringEnabled.value);
    monitoringEnabled.value = engine.monitoringEnabled;
  } catch (error) {
    alert(`Failed to change monitoring: ${error}`);
    monitoringEnabled.value = engine.monitoringEnabled;
  }
};

let unsubscribeStatus: (() => void) | undefined;
watch(isOpen, open => { if (open) void loadDevices(); });
onMounted(() => {
  unsubscribeMonitoring = engine.onMonitoringChange(enabled => { monitoringEnabled.value = enabled; });
  unsubscribeStatus = engine.onStatusChange(status => {
    const reconnected = !bridgeAvailable.value && status.bridgeAvailable;
    bridgeAvailable.value = status.bridgeAvailable;
    engineRunning.value = status.engineRunning;
    lastError.value = status.lastError;
    if (reconnected && isOpen.value) void loadDevices(true);
  });
  if (isOpen.value) void loadDevices();
});
onUnmounted(() => { unsubscribeStatus?.(); unsubscribeMonitoring?.(); });

async function applyDeviceSettings() {
  const { input, output } = selected.value;
  const { input: inputChannel, output: outputChannel } = selectedChannels.value;
  if (!canApply.value || !input?.deviceId || !output?.deviceId || !inputChannel || !outputChannel) return;
  configurationError.value = '';
  applying.value = true;
  try {
    const status = await engine.configureNativeDeviceStream({
      ...(deskEnabled && deskNativeGraph.value ? { audioRoutes: deskNativeGraph.value.audioRoutes } : {}),
      backend: input.backend, outputBackend: output.backend,
      inputDeviceId: input.deviceId, inputDeviceName: input.name,
      inputChannel: inputChannel.first, inputChannelCount: inputChannel.count,
      outputDeviceId: output.deviceId, outputDeviceName: output.name,
      outputChannel: outputChannel.first, outputChannelCount: outputChannel.count,
      sampleRate: selectedSampleRate.value, bufferFrames: selectedBufferFrames.value,
      nativeLooperStorageBudgetBytes: selectedLoopStorageBudget.value,
    });
    adoptConfirmedRoute(status);
    if (deskEnabled) deskRefresh.value++;
    draftEdited.value = false;
  } catch (error) {
    configurationError.value = error instanceof Error ? error.message : String(error);
  } finally {
    applying.value = false;
  }
}

const close = () => emit('update:modelValue', false);
const handleOverlayClick = close;
</script>

<style scoped>
.route-row { align-items: flex-end; }
.route-row > .setting-group { min-width: 0; }
.channel-group { flex: 0 1 38%; }
.refresh-devices { align-self: flex-start; }
@media (max-width: 560px) {
  .route-row { flex-direction: column; align-items: stretch; }
}
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
  backdrop-filter: blur(4px);
}

.modal-container {
  background: var(--bg-panel-secondary);
  border: 3px solid #0d0d0d;
  border-radius: var(--border-radius-hardware);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.03),
    inset 0 -1px 0 rgba(0, 0, 0, 0.8),
    0 8px 32px rgba(0, 0, 0, 0.9);
  width: 90%;
  max-width: 720px;
  max-height: 90vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 24px;
  background: linear-gradient(180deg, #1a1a1a 0%, #0f0f0f 100%);
  border-bottom: 2px solid #0d0d0d;
}

.modal-title {
  font-family: var(--font-hardware);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 2px;
  color: var(--led-red-recording);
}

.close-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 24px;
  cursor: pointer;
}

.modal-content {
  overflow-y: auto;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.setting-row {
  display: flex;
  gap: 16px;
}

.setting-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.setting-group.half {
  flex: 1;
}

.setting-label {
  font-family: var(--font-hardware);
  font-size: 13px;
  letter-spacing: 1.4px;
  color: #888;
}

.device-select {
  background: var(--bg-groove-dark);
  color: var(--text-primary);
  border: 1px solid #333;
  border-radius: 6px;
  padding: 10px 12px;
  font-size: 14px;
}

.setting-help {
  color: #999;
  font-size: 14px;
  line-height: 1.45;
}

.native-status {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
  border-radius: 8px;
  background: rgba(0, 255, 102, 0.08);
  border: 1px solid rgba(0, 255, 102, 0.14);
  font-size: 14px;
}

.native-status.offline {
  background: rgba(255, 0, 51, 0.08);
  border-color: rgba(255, 0, 51, 0.18);
}

.native-status-error {
  color: #ff8b8b;
}

.modal-footer {
  padding: 18px 24px;
  display: flex;
  justify-content: flex-end;
  border-top: 2px solid #0d0d0d;
}
.monitoring-group {
  padding: 16px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
}

.monitoring-label {
  display: flex;
  align-items: center;
  gap: 10px;
}

.monitoring-checkbox {
  display: none;
}

.checkbox-custom {
  width: 18px;
  height: 18px;
  border: 1px solid #555;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.monitoring-checkbox:checked + .checkbox-custom {
  background: var(--led-red-recording);
  box-shadow: var(--glow-red-soft);
}

.warning-box {
  display: flex;
  gap: 12px;
  margin-top: 12px;
  padding: 12px;
  background: rgba(255, 0, 51, 0.08);
  border: 1px solid rgba(255, 0, 51, 0.18);
  border-radius: 8px;
}

.warning-icon {
  font-family: var(--font-hardware);
  color: var(--led-red-recording);
  font-size: 12px;
}

.warning-content {
  color: var(--text-primary);
  font-size: 14px;
}

</style>
