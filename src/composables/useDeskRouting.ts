import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { AudioEngine, type AudioMode } from '../audio/AudioEngine';
import { buildDeskGraph, sameDeskPatch, deskJacks, parseDeskOverrides, peer, type DeskBindings, type DeskLink,
  type RoutingStatus } from '../audio/DeskRouting';
import { deskOverrides } from './rc505MemoryWiring';
import { applyDeskPreferences, deskMixerGain, deskPortPeaks } from './useRc505Preferences';
import { useRc505Memory } from './useRc505Memory';

import { deskPanel, deskSummary, deskMode, deskNativeGraph, deskRefresh } from './deskSettings';
export * from './deskSettings';

function readBindings(key: string): DeskBindings {
  try { return parseDeskOverrides(JSON.parse(localStorage.getItem(key) || '{}')); }
  catch { return {}; }
}

export function useDeskRouting(mode: AudioMode) {
  const engine = AudioEngine.getInstance();
  const memory = useRc505Memory();
  const storageKey = 'webrc505.desk.devices.v1.' + mode;
  try { if (localStorage.getItem('webrc505.desk.mode') === 'select') deskMode.value = 'select'; }
  catch { /* Session only */ }
  const globalBindings = shallowRef(readBindings(storageKey));
  const overrides = deskOverrides[mode];
  const links = shallowRef<DeskLink[]>([]);
  const ready = ref(false);
  const busy = ref(false);
  const running = ref(false);
  const hostPreserved = ref(false);
  let checkHost = mode === 'native';
  const errors = ref('');
  const storageError = ref(false);
  const statuses = shallowRef<RoutingStatus[]>([]);
  const bindings = computed(() => ({...globalBindings.value, ...overrides.value}));
  const graph = computed(() => applyDeskPreferences(mode, buildDeskGraph(bindings.value, links.value, deskMode.value,
    id => deskMixerGain(mode, id))));
  const connectedCtl = computed(() => peer(links.value,'desk-pedal') === 'ctl-exp');
  const connectedDin = computed(() => peer(links.value,'desk-midi') === 'midi-in');
  const connectedUsb = computed(() => peer(links.value,'desk-pc') === 'usb');
  const endpointState = computed(() => {
    const output: Record<string, {label?: string; state: 'online'|'offline'|'pending'|'idle'; level?: number}> = {};
    for (const r of graph.value.audioRoutes) {
      const info = statuses.value.find(s => s.portId === r.portId);
      const id = r.portId.startsWith('desk-pc-') ? 'desk-pc' : r.portId;
      output[id] = {
        label: [output[id]?.label, r.deviceName || r.deviceId].filter(Boolean).join(' / '),
        state: !r.connected ? 'idle' : !running.value || busy.value ? 'pending' : info?.online ? 'online' : 'offline',
        level: r.connected && info?.online ? info.level : 0,
      };
    }
    return output;
  });
  function receiveLinks(items: DeskLink[]) {
    links.value = items;
    ready.value = true;
  }
  watch([globalBindings,deskMode], () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(globalBindings.value));
      localStorage.setItem('webrc505.desk.mode', deskMode.value);
      storageError.value = false;
    } catch { storageError.value = true; }
  });
  watch(graph, value => {
    deskPortPeaks.value = {};
    if (mode === 'native') deskNativeGraph.value = value;
    deskSummary.value = value.audioRoutes.map(r => (r.rearPortId?.replace(/-/g,' ').toUpperCase() ||
      r.portId.replace(/^desk-/,'').replace(/-/g,' ').toUpperCase()) + ' · ' + (r.deviceName || r.deviceId) + ' · ' +
      (r.channelCount === 2 ? r.channel + '/' + (r.channel+1) : r.channel));
  }, { immediate:true });

  // Serialize hardware reconfigurations. Never publish the response of a superseded patch.
  let revision = 0, disposed = false, last = '';
  async function update() {
    revision++;
    if (busy.value || disposed || !ready.value || memory.state.busy) return;
    busy.value = true;
    try {
      while (!disposed && !memory.state.busy) {
        const token = revision;
        const value = graph.value;
        const signature = JSON.stringify([value,deskRefresh.value,running.value]);
        if (signature === last || (mode === 'native' && !running.value)) break;
        errors.value = '';
        statuses.value = [];
        try {
          // Merely reopening the controller must not mute a standalone performance.
          // Read the current host state before sending any patch, including an empty one.
          if (checkHost && !deskRefresh.value && !memory.state.busy) {
            const live = await engine.getNativeAudioRouteStatus();
            if (disposed || memory.state.busy) break;
            if (token !== revision) continue;
            checkHost = false;
            if (live.engineRunning && (live.audioRoutes?.length || !value.audioRoutes.length)) {
              hostPreserved.value = !sameDeskPatch(live.audioRoutes, value.audioRoutes);
              statuses.value = hostPreserved.value ? [] : live.audioRouteStatus ?? [];
              last = signature;
              break;
            }
          }
          checkHost = false;
          hostPreserved.value = false;
          const status = await engine.applyRoutingGraph(value);
          last = signature;
          if (!disposed && token === revision) statuses.value = status;
        } catch (error) {
          last = '';
          if (!disposed && token === revision) errors.value = error instanceof Error ? error.message : String(error);
        }
        if (token === revision) break;
      }
    } finally { busy.value = false; }
  }
  watch([graph,ready,running,deskRefresh,() => memory.state.busy], () => void update(), {flush:'post'});
  let unsubscribe: (()=>void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inventoryTimeout: ReturnType<typeof setTimeout> | undefined;
  const deviceChanged = () => {
    clearTimeout(inventoryTimeout);
    if (mode === 'browser') { deskRefresh.value++; return; }
    // Wait for the driver to finish enumerating. Only retry a failed endpoint
    // in the exact graph this controller owns. Native checks ID, name and range.
    inventoryTimeout = setTimeout(async () => {
      if (disposed || !running.value || hostPreserved.value || busy.value || memory.state.busy) return;
      const failed = graph.value.audioRoutes.some(r => r.connected &&
        engine.getRoutingStatus().some(s => s.portId === r.portId && !s.online));
      if (!failed) return;
      try {
        const live = await engine.getNativeAudioRouteStatus();
        if (!disposed && live.engineRunning && sameDeskPatch(live.audioRoutes, graph.value.audioRoutes)) deskRefresh.value++;
      } catch { /* Do not reconfigure an unreachable host. */ }
    }, 1500);
  };
  onMounted(() => {
    unsubscribe = engine.onStatusChange(s => {
      if (running.value && !s.engineRunning) { last = ''; statuses.value = []; deskPortPeaks.value = {}; }
      running.value = !!s.engineRunning;
    });
    if (mode === 'browser' && !ready.value) {
      // Set up the muted graph before automatic permission restoration or lazy desk loading.
      void engine.applyRoutingGraph({ audioRoutes: [] }).catch(error => { errors.value = String(error); });
    }
    navigator.mediaDevices?.addEventListener?.('devicechange', deviceChanged);
    timer = setInterval(() => {
      if (!running.value || hostPreserved.value || busy.value || document.hidden || !graph.value.audioRoutes.length || errors.value) return;
      statuses.value = engine.getRoutingStatus();
      const peaks: Record<string, number> = {};
      for (const r of graph.value.audioRoutes) {
        const status = statuses.value.find(s => s.portId === r.portId);
        if (r.rearPortId && r.connected && status?.online) peaks[r.rearPortId] = status.level ?? 0;
      }
      deskPortPeaks.value = peaks;
    }, 125);
  });
  onBeforeUnmount(() => {
    disposed = true;
    unsubscribe?.();
    clearInterval(timer);
    clearTimeout(inventoryTimeout);
    navigator.mediaDevices?.removeEventListener?.('devicechange', deviceChanged);
    deskNativeGraph.value = undefined;
    deskPortPeaks.value = {};
    deskPanel.value = '';
  });
  return {globalBindings, overrides, bindings, links, receiveLinks, connectedCtl, connectedDin, connectedUsb, graph, endpointState,
    hostPreserved, errors, storageError, statuses, running, busy, memory:memory.state, jacks:deskJacks};
}
export type DeskSession = ReturnType<typeof useDeskRouting>;
