import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { AudioEngine, type AudioMode } from '../audio/AudioEngine';
import { NativeBridgeClient } from '../audio/NativeBridgeClient';
import { MidiClockEstimator } from '../audio/MidiClockEstimator';
import { decodeDeskMessage, DeskMidiDispatcher, resolveMidiBindings, parseMidiBindings,
  type DeskMessage, type MidiBinding } from '../audio/deskMidi';
import { Transport } from '../core/Transport';
import { TrackState } from '../core/types';
import { getDeviceTrackController } from './deviceTrackControllers';
import { midiMemory } from './rc505MemoryWiring';
import { midiSystem } from './deskMidiSystem';
import { useRc505Memory } from './useRc505Memory';
import { useFxPanelState } from './useFxPanelState';
import { useUiLanguage } from './useUiLanguage';
import { useDeskPedal } from './deskPedal';
import { isBrowserInputFilter } from './browserTrackFxParameters';

export { midiSystem, midiMemory };
export interface MidiDeskProps {
  open: boolean;
  mode: AudioMode;
  connectedDin: boolean;
  connectedUsb: boolean;
  connectedCtl?: boolean;
  patchMode: 'physical'|'select';
}

interface Port { id:string; name:string }
interface NativeMidiState {
  inputs:Port[];
  connected:string[];
  lastEvent?: (DeskMessage & { seq:number }) | null;
  memoryRequest?:{seq:number;slot:number} | null;
  clockBpm?:number;
  error?:string;
  learn?:boolean;
}

interface DeviceSettings {
  expanded:boolean;
  din:string;
  usb:string;
  extra:string[];
  clockPort:string;
  syncMode:'tempo'|'rhythm'|'all';
  authorized:boolean;
  globals:MidiBinding[];
}

const key = (mode:AudioMode) => 'webrc505.desk-midi.v1.' + mode;
function read(mode:AudioMode):DeviceSettings {
  try {
    const o = JSON.parse(localStorage.getItem(key(mode)) ?? 'null');
    if (o && [o.din,o.usb,o.clockPort].every(v => typeof v === 'string') &&
       Array.isArray(o.extra) && o.extra.every((v:unknown) => typeof v === 'string') &&
       ['tempo','rhythm','all'].includes(o.syncMode)) {
      return {expanded:o.expanded === true, authorized:o.authorized === true, din:o.din, usb:o.usb, extra:o.extra,
        clockPort:o.clockPort, syncMode:o.syncMode, globals:parseMidiBindings(o.globals,true)};
    }
  } catch { /* Invalid preferences do not select other ports. */ }
  return {expanded:false,din:'',usb:'',extra:[],clockPort:'',syncMode:'all',authorized:false,globals:parseMidiBindings(undefined)};
}

export const deskMidiStatus = ref({ connected:false, active:false, names:[] as string[] });

export function useMidiDesk(props:Readonly<MidiDeskProps>) {
  const engine = AudioEngine.getInstance();
  const memory = useRc505Memory();
  const { language } = useUiLanguage();
  const tr = (cn:string,en:string) => language.value === 'zh-CN' ? cn : en;
  const settings = ref(read(props.mode));
  const inputs = shallowRef<Port[]>([]);
  const connected = shallowRef<string[]>([]);
  const last = shallowRef<DeskMessage>();
  const bpm = ref<number|null>(null);
  const learning = ref(false);
  const learned = shallowRef<DeskMessage>();
  const busy = ref(false);
  const error = ref('');
  const slotMemory = computed(() => midiMemory[props.mode].value);
  const ports = computed(() => {
    const p = settings.value;
    const select = props.patchMode === 'select';
    const ids = [select || props.connectedDin ? p.din : '', select || props.connectedUsb ? p.usb : ''];
    // Extra inputs are upstream ports of the computer's USB link.
    if (p.expanded && (select || props.connectedUsb)) ids.push(...p.extra);
    return [...new Set(ids.filter(Boolean))];
  });
  const config = computed(() => {
    const {clockPort,syncMode,expanded,globals} = settings.value;
    return {
      ...midiSystem.value, ports:ports.value,
      clockPort:ports.value.includes(clockPort) ? clockPort : '', syncMode,
      bindings:resolveMidiBindings(ports.value,midiSystem.value.controlChannel,expanded,slotMemory.value,globals),
      learn:learning.value
    };
  });

  let generation = 0;
  let activeTimer:number|undefined;
  let learnedTimer:number|undefined;
  function activity(m?:DeskMessage) {
    if (m) last.value = m;
    if (deskMidiStatus.value.active) return;
    deskMidiStatus.value.active = true;
    activeTimer = window.setTimeout(() => { deskMidiStatus.value.active = false; },150);
  }
  function cancelLearn() {
    learning.value = false;
    window.clearTimeout(learnedTimer);
  }
  function startLearn() {
    cancelLearn();
    learned.value = undefined;
    error.value = '';
    if (!connected.value.length) {
      error.value = tr('请先选择并接通 MIDI 输入。','Select and wire a MIDI input first.');
      return;
    }
    learning.value = true;
    learnedTimer = window.setTimeout(() => {
      cancelLearn();
      error.value = tr('学习已超时，请再试一次。','Learn timed out. Try again.');
    },10000);
  }
  function capture(m:DeskMessage) {
    if (!learning.value || m.type === 'pc' || (m.type === 'note' && !m.value)) return;
    learned.value = {...m};
    cancelLearn();
  }

  function recall(slot:number) {
    if (slot < 1 || slot > 99 || memory.state.busy || memory.state.number === slot) return;
    void memory.load(slot).catch(() => { error.value = tr('无法切换存储。请确认已停止录放并保存更改。','Cannot recall Memory. Stop transport and save edits first.'); });
  }
  function reportAction() { error.value = tr('当前音频状态不允许此 MIDI 操作。','MIDI action unavailable in the current audio state.'); }
  async function action(b:MidiBinding,value:number,fromPedal=false) {
    if ((!fromPedal && props.mode !== 'browser') || !engine.getUiStatus().ready || memory.state.busy) return;
    const [path,i,command] = b.target.split('.');
    const percent = Math.round(value * 100 / 127);
    const toggle = (on:boolean) => b.mode === 'momentary' ? value !== 0 : !on;
    if (path === 'master') return engine.setOutputLevel(percent);
    if (path === 'all') {
      if (i === 'start') engine.playAllTracks();
      else engine.stopAllTracks();
    } else if (path === 'track') {
      const id = Number(i);
      const controller = getDeviceTrackController(id);
      if (command === 'fx') {
        const before = engine.getTrackFxApply(id)[0];
        if (before) await engine.setTrackFxApply(id,toggle(before.applied));
      } else if (command === 'level') {
        await controller?.handleLevelChange(Math.round(value * 200 / 127));
      } else if (command === 'rec') await controller?.handleRecPlay();
      // Direct MIDI STOP must not become a panel double-click clear gesture.
      else if (command === 'stop') await engine.tracks[id-1]?.triggerStop();
    } else if (path === 'inputFx' || path === 'trackFx') {
      const fx = useFxPanelState(path === 'inputFx' ? 'input' : 'track');
      const slot = fx.slots.value.find(s => s.id === i);
      if (!slot) return;
      if (command === 'knob') {
        const named = slot.namedParametersByType?.[slot.type];
        const field = slot.type === 'FLANGER' ? 'official_e_level'
          : path === 'inputFx' && isBrowserInputFilter(slot.type) ? 'official_cutoff' : undefined;
        if (props.mode === 'browser' && field && named?.[field] !== undefined) {
          slot.namedParametersByType = { ...slot.namedParametersByType, [slot.type]:{...named,[field]:percent} };
        } else slot.value = percent;
      } else slot.active = toggle(slot.active);
    }
  }
  useDeskPedal(() => props.mode,() => !!props.connectedCtl,action);
  const dispatcher = new DeskMidiDispatcher({
    note: n => engine.dispatchDeskMidiNote(n),
    action: (b,v) => { void action(b,v).catch(reportAction); },
    memory:recall,
  });
  const estimator = new MidiClockEstimator();
  let lastTempo = 0;
  let lastTick = 0;
  function resetClock() {
    lastTempo = 0;
    lastTick = 0;
    estimator.reset();
    bpm.value = null;
  }
  function realtime(portId:string,status:number,time:number) {
    if (portId !== config.value.clockPort || learning.value || memory.state.busy) return;
    const {syncMode} = config.value;
    if (status === 0xf8) {
      lastTick = performance.now();
      const s = estimator.push(time,portId);
      if (s.controlReady && s.bpm !== null) {
        const tempo = Math.round(s.bpm * 100) / 100;
        if (tempo < 40 || tempo > 300) return;
        bpm.value = tempo;
        // The existing engine does not time-stretch committed PCM at each clock tick.
        if (Math.abs(lastTempo-tempo) >= 0.05 && engine.getUiStatus().ready &&
            !engine.tracks.some(t => t.state !== TrackState.EMPTY)) {
          Transport.getInstance().setBpm(tempo);
          lastTempo = tempo;
        }
      }
    } else if (syncMode !== 'tempo' && engine.getUiStatus().ready) {
      if (status === 0xfa || status === 0xfb) {
        if (syncMode === 'all') engine.playAllTracks();
        engine.rhythmEngine.start();
      } else if (status === 0xfc) {
        if (syncMode === 'all') engine.stopAllTracks();
        engine.rhythmEngine.stop();
      }
    }
  }

  let access:MIDIAccess|undefined;
  const listening = new Map<MIDIInput,(ev:MIDIMessageEvent)=>void>();
  function onMidi(portId:string,ev:MIDIMessageEvent) {
    const data = ev.data;
    if (!data?.length || props.mode !== 'browser') return;
    try {
      if (data[0]! >= 0xf8) {
        if (portId === config.value.clockPort) activity();
        realtime(portId,data[0]!,ev.timeStamp);
        return;
      }
      const m = decodeDeskMessage(portId,data);
      if (!m) return;
      activity(m);
      if (learning.value) { capture(m); return; }
      if (memory.state.busy) return;
      dispatcher.dispatch(m,ev.timeStamp,config.value);
    } catch { reportAction(); }
  }

  function refreshBrowser() {
    const found:MIDIInput[] = [];
    access?.inputs.forEach(p => { if (p.state === 'connected') found.push(p); });
    inputs.value = found.map(p => ({id:p.id,name:p.name || p.id}));
    const next = found.filter(p => ports.value.includes(p.id));
    for (const [p,handler] of listening) {
      if (!next.includes(p)) {
        p.removeEventListener('midimessage',handler);
        listening.delete(p);
        dispatcher.release(p.id);
        if (p.id === config.value.clockPort) resetClock();
        void p.close?.().catch(reportAction);
      }
    }
    for (const p of next) {
      if (listening.has(p)) continue;
      const handler = (ev:MIDIMessageEvent) => onMidi(p.id,ev);
      listening.set(p,handler);
      p.addEventListener('midimessage',handler);
      void p.open?.().catch(() => {
        if (!listening.has(p)) return;
        p.removeEventListener('midimessage',handler);
        listening.delete(p);
        connected.value = connected.value.filter(id => id !== p.id);
        error.value = tr('无法打开此 MIDI 端口。','Cannot open this MIDI port.');
      });
    }
    connected.value = [...listening.keys()].map(p => p.id);
  }
  let bridge:NativeBridgeClient|undefined;
  let pending = false;
  let toSend = false;
  let running = false;
  let eventSeq:number|undefined;
  let memorySeq:number|undefined;
  let pollTimer:number|undefined;
  let bridgeUnavailable = false;
  async function exchange(post = false) {
    if (props.mode !== 'native') return;
    toSend ||= post;
    if (running) { pending = true; return; }
    running = true;
    const token = generation;
    let retryPost = false;
    try {
      bridge ??= new NativeBridgeClient();
      do {
        pending = false;
        const send = toSend;
        retryPost = send;
        toSend = false;
        const body = send ? config.value : undefined;
        const state = await bridge.deskMidi<NativeMidiState>(body);
        if (token !== generation) return;
        if (pending && toSend) continue;
        if (bridgeUnavailable) error.value = '';
        bridgeUnavailable = !!state.error;
        if (state.error) error.value = tr('本机 MIDI 端口不可用，请检查设备。','Native MIDI port unavailable. Check the device.');
        inputs.value = state.inputs;
        connected.value = state.connected;
        bpm.value = state.clockBpm || null;
        const event = state.lastEvent;
        if (event) {
          if (eventSeq !== undefined && event.seq > eventSeq) {
            activity(event);
            if (state.learn) capture(event);
          }
          eventSeq = event.seq;
        } else eventSeq ??= 0;
        if (state.memoryRequest) {
          const {seq,slot} = state.memoryRequest;
          if (memorySeq !== undefined && seq > memorySeq && !learning.value) recall(slot);
          memorySeq = seq;
        } else memorySeq ??= 0;
      } while (pending);
    } catch {
      if (token === generation) {
        toSend ||= retryPost || (settings.value.authorized && ports.value.length > 0);
        bridgeUnavailable = true;
        connected.value = [];
        error.value = tr('本机 MIDI 服务未连接，请检查宿主版本和运行状态。','Check the Native MIDI service and host version.');
      }
    } finally {
      running = false;
      if (pending && token !== generation) void exchange(toSend);
    }
  }
  async function connect() {
    const token = generation;
    error.value = '';
    busy.value = true;
    try {
      if (props.mode === 'native') {
        await exchange();
        return;
      }
      if (!navigator.requestMIDIAccess) {
        error.value = tr('浏览器不支持 Web MIDI。','Web MIDI is unavailable in this browser.');
        return;
      }
      if (!access) {
        const granted = await navigator.requestMIDIAccess();
        if (token !== generation) return;
        access = granted;
        access.addEventListener('statechange',refreshBrowser);
      }
      settings.value.authorized = true;
      engine.disconnectMidiInput();
      refreshBrowser();
    } catch {
      if (token === generation) error.value = tr('无法读取 MIDI 设备，请检查浏览器权限。','Check MIDI permission in the browser.');
    } finally {
      if (token === generation) busy.value = false;
    }
  }
  function detach() {
    generation++;
    busy.value = false;
    cancelLearn();
    window.clearTimeout(activeTimer);
    window.clearInterval(pollTimer);
    access?.removeEventListener('statechange',refreshBrowser);
    access = undefined;
    refreshBrowser();
    dispatcher.release();
    deskMidiStatus.value = { connected:false,active:false,names:[] };
    eventSeq = memorySeq = undefined;
    bridgeUnavailable = false;
    pending = toSend = false;
    resetClock();
    error.value = '';
    last.value = undefined;
  }

  watch(() => props.mode, mode => {
    detach();
    settings.value = read(mode);
    const token = generation;
    // The cable desk restores links asynchronously. A fresh page must not
    // overwrite a live host with an empty set before that restoration.
    if (mode === 'native' && (props.open || settings.value.authorized)) {
      void exchange(settings.value.authorized && ports.value.length > 0);
    }
    if (mode === 'browser' && settings.value.authorized) {
      // Never show the browser permission prompt until a user presses Connect.
      void navigator.permissions?.query({name:'midi' as PermissionName}).then(result => {
        if (token === generation && result.state === 'granted') void connect();
      }).catch(() => {});
    }
    pollTimer = window.setInterval(() => {
      if (props.mode === 'native' && (props.open || settings.value.authorized)) {
        void exchange();
      } else if (lastTick && performance.now() - lastTick > 1000) resetClock();
    },250);
  },{immediate:true});
  watch(() => props.open, open => {
    if (!open) cancelLearn();
    else if (props.mode === 'native') void exchange();
  });
  watch(settings, v => {
    try { localStorage.setItem(key(props.mode),JSON.stringify(v)); }
    catch { error.value = tr('无法保存 MIDI 首选项。','Could not save MIDI preferences.'); }
  },{deep:true});
  watch(config, (current,previous) => {
    if (JSON.stringify(previous) === JSON.stringify(current)) return;
    if (props.mode === 'native') {
      if (settings.value.authorized) void exchange(true);
    } else if (access) {
      // Disconnects on one port must not silence a held note on another.
      for (const id of previous.ports) {
        const routing = (s:typeof current) => JSON.stringify([s.notes,s.voiceChannel,s.learn,s.bindings.filter(b=>b.portId===id)]);
        if (!current.ports.includes(id) || routing(current) !== routing(previous)) dispatcher.release(id);
      }
      refreshBrowser();
    }
  });
  watch(() => config.value.clockPort,resetClock);
  watch(() => memory.state.busy, value => {
    if (value) { cancelLearn(); dispatcher.release(); }
  },{flush:'sync'});
  watch([connected,inputs],() => {
    deskMidiStatus.value.connected = connected.value.length > 0;
    deskMidiStatus.value.names = inputs.value.filter(i => connected.value.includes(i.id)).map(i => i.name);
    if (!connected.value.length && learning.value) cancelLearn();
  });
  onBeforeUnmount(detach);

  return {
    tr, settings, inputs, connected, ports, bpm, last, error, busy, learned, learning,
    connect, startLearn, cancelLearn, slotMemory, memoryNumber:computed(() => memory.state.number),
    saveBindings(global:boolean, next:MidiBinding[]) {
      if (global) settings.value.globals = parseMidiBindings(next,true);
      else midiMemory[props.mode].value = next;
    },
    selectPort() {
      settings.value.authorized = true;
      if (props.mode === 'native') engine.disconnectMidiInput();
    },
  };
}
