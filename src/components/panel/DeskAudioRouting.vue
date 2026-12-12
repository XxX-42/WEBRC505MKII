<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { AudioEngine, type AudioMode } from '../../audio/AudioEngine';
import { deskJacks, parseDeskOverrides, peer, type DeskBinding, type DeskJack } from '../../audio/DeskRouting';
import { deskMode, deskPanel, deskRefresh, type DeskSession } from '../../composables/useDeskRouting';
import { useUiLanguage } from '../../composables/useUiLanguage';
import { readNativeRouteCatalog, saveNativeRouteCatalog } from '../../audio/nativeRouteCatalogCache';
import type { NativeAudioInterface } from '../../audio/NativeBridgeClient';

interface Endpoint {
  id: string; deviceId: string; name: string; backend?: 'ASIO'|'WASAPI';
  channels: number; channelNames?: string[]; available?: boolean;
}
const { session, mode } = defineProps<{ session: DeskSession; mode: AudioMode }>();
const { bindings, overrides, globalBindings, graph, hostPreserved, busy, statuses, running, memory, errors, storageError, links } = session;
const { language, feedback } = useUiLanguage();
const zh = computed(() => language.value === 'zh-CN');
const tr = (cn:string,en:string) => zh.value ? cn : en;
const engine = AudioEngine.getInstance();
const dialog = ref<HTMLDialogElement>();
const jack = computed(() => deskJacks.find(j => j.id === deskPanel.value) ?? deskJacks[0]!);
const isOpen = computed(() => !!deskPanel.value && deskPanel.value !== 'midi');
const scope = ref<'global'|'memory'>('global');
const input = computed(() => jack.value.direction === 'input');
const list = shallowRef<{ input:Endpoint[]; output:Endpoint[] }>({input:[],output:[]});
const options = computed(() => list.value[jack.value.direction]);
const selected = ref('');
const channel = ref('');
const tracks = ref<number[]>([]);
const thru = ref(true);
const rhythm = ref(true);
const refreshing = ref(false);
const unavailable = ref(false);
const monitor = ref(engine.monitoringEnabled);
const monitorError = ref(false);
const saved = ref(false);
const selectedDevice = computed(() => options.value.find(o=>o.id===selected.value));
const displayed = computed(() => graph.value.audioRoutes.find(r=>r.portId===jack.value.id));
const activeStatus = computed(() => statuses.value.find(s=>s.portId===jack.value.id));
const label = (item:DeskJack) => item.label[zh.value ? 0 : 1];
const path = (j:DeskJack) => j.ports.map(p => peer(links.value,p)?.toUpperCase().replace(/-/g,' ')).filter(Boolean).join(' + ');
const channels = computed(() => {
  const device = selectedDevice.value;
  if (!device) return [];
  const result: {id:string; text:string}[] = [];
  for (let i=1; i<=device.channels; i++) {
    const name = device.channelNames?.[i-1];
    const prefix = name ? name + ' · ' : '';
    if (i % 2 && i<device.channels) result.push({id:i+':2',text:prefix+i+'/'+(i+1)+' · '+tr('立体声','Stereo')});
    result.push({id:i+':1',text:prefix+i+' · '+tr('单声道','Mono')});
  }
  return result;
});
function loadDraft() {
  const id = jack.value.id;
  const route = (scope.value==='memory' && overrides.value[id]) || globalBindings.value[id];
  const device = options.value.find(o => o.deviceId===route?.deviceId && o.backend===route?.backend);
  selected.value = device?.id ?? '';
  channel.value = route && device ? route.channel+':'+route.channelCount : '';
  tracks.value = route?.tracks?.slice() ?? [1,2,3,4,5];
  thru.value = route?.thru ?? true;
  rhythm.value = route?.rhythm ?? true;
  saved.value = false;
}
let probeId = 0;
async function changeDevice() {
  const token = ++probeId;
  const count = selectedDevice.value?.channels ?? 0;
  channel.value = count ? (count>1 && !['desk-mic-1','desk-mic-2','desk-guitar'].includes(jack.value.id) ? '1:2':'1:1') : '';
  const device = selectedDevice.value;
  if (!device || mode !== 'browser' || input.value || typeof AudioContext === 'undefined' ||
      !('setSinkId' in AudioContext.prototype)) return;
  // MediaDevices normally omits output channel counts. Probe only the output
  // the user explicitly selected, with no source nodes attached.
  let probe: AudioContext | undefined;
  try {
    probe = new AudioContext();
    await (probe as AudioContext & {setSinkId(id:string): Promise<void>}).setSinkId(device.deviceId);
    if (token !== probeId || selectedDevice.value !== device || !isOpen.value) return;
    const actual = Math.min(32,probe.destination.maxChannelCount || 2);
    list.value={...list.value,output:list.value.output.map(o=>o===device?{...o,channels:actual}:o)};
    if (actual===1) channel.value='1:1';
  } catch { /* The live graph reports activation or device failures on apply. */ }
  finally { await probe?.close().catch(()=>{}); }
}
function apply() {
  const device=selectedDevice.value, id=jack.value.id;
  if (!device || !channels.value.some(c=>c.id===channel.value) || device.available===false || memory.busy) return;
  const [first,count] = channel.value.split(':').map(Number);
  const next:DeskBinding = {deviceId:device.deviceId,deviceName:device.name,backend:device.backend,channel:first!,
    channelCount:count as 1|2, tracks:tracks.value.slice().sort(),thru:thru.value,...(!input.value?{rhythm:rhythm.value}:{})};
  const target=scope.value==='memory'?overrides:globalBindings;
  target.value=parseDeskOverrides({...target.value,[id]:next});
  saved.value=true;
  deskRefresh.value++;
}
function clear() {
  const target=scope.value==='memory'?overrides:globalBindings;
  const copy={...target.value};
  delete copy[jack.value.id];
  target.value=copy;
  scope.value='global';
  loadDraft();
}
let serial=0;
async function refresh(authorize=false) {
  const ticket=++serial;
  refreshing.value=true;
  unavailable.value=false;
  try {
    if (mode==='native') {
      let catalog;
      try {
        catalog=await engine.getNativeAudioRoutes();
        if (ticket!==serial) return;
        saveNativeRouteCatalog(catalog);
      } catch {
        unavailable.value=true;
        catalog=readNativeRouteCatalog();
      }
      const native=(items:NativeAudioInterface[]) => items.filter(o=>!!o.deviceId).map(o=>({...o,deviceId:o.deviceId!}));
      list.value={input:native(catalog?.inputs??[]),output:native(catalog?.outputs??[])};
    } else {
      if (authorize) await engine.getDevices();
      const all=await navigator.mediaDevices.enumerateDevices();
      if (ticket!==serial) return;
      const devices=(kind:MediaDeviceKind):Endpoint[] => all.filter(d=>d.kind===kind && d.deviceId).map((d,i)=>{
        const caps=(d as InputDeviceInfo).getCapabilities?.();
        const count=caps?.channelCount?.max;
        return {id:d.deviceId,deviceId:d.deviceId,name:d.label || (kind==='audioinput'?tr('输入','Input'):tr('输出','Output'))+' '+(i+1),
          channels:Math.min(32, count || Math.max(2, ...Object.values(bindings.value).filter(r=>r.deviceId===d.deviceId).map(r=>r.channel+r.channelCount-1)))};
      });
      list.value={input:devices('audioinput'),output:devices('audiooutput')};
    }
    loadDraft();
  } catch { unavailable.value=true; }
  finally { if (ticket===serial) refreshing.value=false; }
}
function message(error:string) {
  const reasons: Array<[RegExp,string,string]> = [
    [/channel-unavailable|channels are unavailable/i,'所选通道不可用，请重新选择通道。','Selected channel unavailable. Choose another channel.'],
    [/permission|notallowed|denied/i,'设备未授权，请检查浏览器权限。','Device access denied. Check browser permissions.'],
    [/device-mismatch|name changed|device-unavailable|offline|notfound/i,'已绑定设备离线或身份不匹配，未切换到其他设备。','Bound device missing or changed. No fallback selected.'],
    [/output-selection-unavailable/i,'当前浏览器不支持指定输出设备。','This browser cannot select an output device.'],
    [/wasm-split-input/i,'WASM 录放仅支持共享输入。请改用标准浏览器引擎进行分轨录音。','Use the standard browser engine to record separate inputs.'],
    [/notreadable|failed to open device|did not deliver audio/i,'设备无法打开或未传输音频，请检查是否被占用。','No audio from device. Check whether another app is using it.'],
  ];
  const reason=reasons.find(([pattern])=>pattern.test(error));
  return reason ? tr(reason[1],reason[2]) : feedback(error);
}
function close() { deskPanel.value=''; }
function closeSettings() { close(); window.dispatchEvent(new CustomEvent('rc505-open-audio-settings')); }
async function toggleThru() {
  monitorError.value=false;
  try { await engine.setMonitoring(!monitor.value); monitor.value=engine.monitoringEnabled; }
  catch { monitorError.value=true; }
}
let unmonitor:(()=>void)|undefined;
onMounted(()=>{ unmonitor=engine.onMonitoringChange(v=>{monitor.value=v;}); });
onBeforeUnmount(()=>{ ++serial;unmonitor?.();dialog.value?.close(); });
watch(isOpen, async open=>{
  if (!open) { ++serial;dialog.value?.close(); return; }
  await nextTick();
  if (isOpen.value) { dialog.value?.showModal(); void refresh(); }
},{immediate:true});
watch([jack,()=>memory.number],()=>{
  scope.value=overrides.value[jack.value.id]?'memory':'global';loadDraft();
},{immediate:true});
watch(scope,loadDraft);
watch([selected,channel,tracks,thru,rhythm],()=>{saved.value=false;},{flush:'sync'});
</script>

<template>
<Teleport to="body">
  <dialog ref="dialog" data-testid="desk-routing" aria-labelledby="routing-title" @cancel.prevent="close" @click.self="close" @keydown.stop>
    <div class="box">
      <header>
        <div><small>{{ mode==='native'?'NATIVE':'WEB AUDIO' }}　/　{{ tr('桌面接线','Cable desk') }}</small>
          <h2 id="routing-title">{{ tr('音频路由','Audio routing') }}</h2></div>
        <select v-model="deskMode" data-testid="desk-mode" :aria-label="tr('接线模式','Wiring mode')">
          <option value="physical">{{ tr('真实接线','Physical patch') }}</option>
          <option value="select">{{ tr('接线选设备','Device selection') }}</option>
        </select>
        <button data-testid="desk-close" class="close" :aria-label="tr('关闭','Close')" @click="close">×</button>
      </header>
      <div class="body">
        <nav :aria-label="tr('桌面设备','Desk devices')">
          <template v-for="(item,i) in deskJacks" :key="item.id">
            <small v-if="i===0||deskJacks[i-1]?.direction!==item.direction">{{ item.direction==='input'?tr('输入','INPUT'):tr('输出','OUTPUT') }}</small>
            <button :data-route-jack="item.id" :aria-pressed="item.id===jack.id" @click="deskPanel=item.id">
              <i :class="{live:statuses.some(s=>s.portId===item.id&&s.online),assigned:!!bindings[item.id]}"></i>{{ label(item) }}
              <span v-if="overrides[item.id]">M</span>
            </button>
          </template>
        </nav>
        <section>
          <div class="heading">
            <h3>{{ label(jack) }}</h3>
            <span class="state" :class="{live:activeStatus?.online}">
              {{ activeStatus?.online ? tr('已接通','Live') : !displayed ? tr('未绑定','Unassigned') : !displayed.connected ? tr('线未接通','Unpatched') : busy ? tr('连接中','Connecting') : !running ? tr('待启动','Standby') : tr('离线','Offline') }}
            </span>
          </div>
          <p class="signal">{{ path(jack) || (deskMode==='select' ? tr('拔线后保留设备','Route stays active after unplugging') : tr('将线材两端分别接到设备和背板','Connect both the device and the rear jack')) }}</p>
          <div class="meter"><div :style="{width:Math.min(100,100*(activeStatus?.level??0))+'%'}"></div></div>
          <small class="metrics" v-if="mode==='native' && activeStatus?.online && activeStatus.driftPpm !== undefined">
            {{ tr('时钟偏差','Drift') }} {{ activeStatus.driftPpm.toFixed(1) }} ppm ·
            {{ tr('欠载','Underruns') }} {{ activeStatus.underruns ?? '—' }} ·
            {{ tr('溢出','Overruns') }} {{ activeStatus.overruns ?? '—' }}
          </small>
          <div class="field">
            <label for="desk-interface">{{ input?tr('输入接口','Input interface'):tr('输出接口','Output interface') }}</label>
            <button class="link" :disabled="refreshing" @click="refresh(false)">{{ refreshing?tr('检测中…','Scanning…'):tr('刷新设备','Refresh') }}</button>
          </div>
          <select id="desk-interface" v-model="selected" data-testid="desk-device" :disabled="refreshing" @change="changeDevice">
            <option value="" disabled>{{ tr('选择设备','Choose interface') }}</option>
            <option v-for="d in options" :key="d.id" :value="d.id" :disabled="d.available===false">{{ d.backend?d.backend+' · ':'' }}{{ d.name }}</option>
          </select>
          <button v-if="mode==='browser' && !options.length && !refreshing" class="link" @click="refresh(true)">{{ tr('授权麦克风并列出设备','Grant microphone access and list devices') }}</button>
          <p v-if="!selected&&displayed" class="warning">{{ tr('未找到已绑定设备','Bound device not found') }} · {{ displayed.deviceName }}</p>
          <div class="pair">
            <label>{{ tr('通道','Channels') }}
              <select v-model="channel" data-testid="desk-channel" :disabled="!selectedDevice">
                <option disabled value="">{{ tr('选择通道','Choose channel') }}</option>
                <option v-for="c in channels" :key="c.id" :value="c.id">{{ c.text }}</option>
              </select>
            </label>
            <label>{{ tr('保存位置','Save to') }}
              <select v-model="scope" data-testid="desk-scope">
                <option value="global">{{ tr('全局','Global') }}</option>
                <option value="memory">Memory {{ String(memory.number??1).padStart(2,'0') }}</option>
              </select>
            </label>
          </div>
          <div class="field">
            <span>{{ input ? tr('录入轨道','Record to tracks'):tr('播放轨道','Play tracks') }}</span>
            <button class="link" v-if="scope==='memory' && overrides[jack.id]" data-testid="desk-inherit" :disabled="memory.busy||busy" @click="clear">{{ tr('恢复继承','Inherit global') }}</button>
          </div>
          <div class="tracks">
            <label v-for="n in 5" :key="n"><input type="checkbox" :value="n" v-model="tracks"><b>{{ n }}</b></label>
          </div>
          <div class="checks">
            <label><input type="checkbox" v-model="thru">{{ tr('输入直通','Input thru') }}</label>
            <label v-if="!input"><input type="checkbox" v-model="rhythm">{{ tr('节奏','Rhythm') }}</label>
            <button class="link" :disabled="!running" @click="toggleThru">{{ tr('直通总开关','Master thru') }} · {{ monitor?'ON':'OFF' }}</button>
          </div>
          <p class="help">{{ scope==='memory' ? tr('应用后执行 WRITE，写入当前存档。','Use WRITE after applying to save this Memory.') : overrides[jack.id] ? tr('当前存档覆盖了此全局配置。','Current Memory overrides this binding.') : tr('无独立绑定的存档使用这项设置。','Used by memories without an override.') }}</p>
          <p class="warning" v-if="hostPreserved">
            {{ tr('本机仍在使用原有通路。更改接线或应用桌面配置后生效。','Native is using its previous routes. Edit the patch or apply this desk to take over.') }}
            <button class="link" @click="deskRefresh++">{{ tr('应用当前接线','Apply desk patch') }}</button>
          </p>
          <p role="alert" class="warning" v-if="storageError">{{ tr('无法写入本机存储，本次会话仍有效。','Local storage unavailable. Session only.') }}</p>
          <p role="alert" class="warning" v-if="errors||activeStatus?.error||monitorError">{{ message(errors || activeStatus?.error || 'Audio diagnostic received.') }}</p>
          <p role="alert" class="warning" v-if="unavailable">{{ tr('设备列表不可用，请检查权限或本机服务。','Check device access or the Native host.') }}</p>
          <button v-if="mode==='native'&&!running" class="link" @click="closeSettings">{{ tr('配置本机主设备并启动音频','Configure primary devices and start audio') }} ↗</button>
          <p v-if="saved && !errors && !busy" role="status">{{ tr('绑定已更新','Binding updated') }}</p>
        </section>
      </div>
      <footer>
        <button @click="clear" :disabled="busy||memory.busy||!(scope==='global'?globalBindings:overrides)[jack.id]">{{ tr('移除绑定','Unbind') }}</button>
        <button v-if="jack.ports.includes('desk-pc')" @click="deskPanel='midi'">USB MIDI →</button>
        <button class="apply" data-testid="desk-apply" :disabled="!selectedDevice||!channel||busy||memory.busy||refreshing" @click="apply">{{ tr('应用绑定','Apply binding') }}</button>
      </footer>
    </div>
  </dialog>
</Teleport>
</template>

<style scoped>
dialog {width:min(702px,96vw);max-height:92dvh;color:#ecf0f7;background:#191c21;border:1px solid #444952;border-radius:16px;padding:0;margin:auto;box-shadow:0 26px 82px #000b;font:14px/1.5 system-ui,sans-serif;color-scheme:dark}
dialog::backdrop{background:#05070bad;backdrop-filter:blur(4px)}
button,select{font:inherit;color:inherit;background:#23272e;border:1px solid #3c424c;border-radius:7px;min-height:34px;padding:6px 12px;cursor:pointer;min-width:0}
button:hover:not(:disabled),select:hover:not(:disabled){border-color:#75859b;background:#323942}
button:disabled,select:disabled{opacity:.48;cursor:default}
header,footer,.heading,.field,.checks,.tracks{display:flex;align-items:center;gap:12px}
header,footer{padding:16px 22px;background:#131519}
header{border-bottom:1px solid #343840}
small{font-size:11px;letter-spacing:.12em;color:#9aa8bc;font-weight:650}
header div{flex:1}
h2,h3,p{margin:0}
h2{font-size:20px;font-weight:670}
h3{font-size:18px}
.close,.link{background:none;border-color:transparent;line-height:1.2}
.close{font-size:24px;padding:2px 8px}
.link{font-size:12px;color:#85ccff;padding:0 4px}
.body{display:grid;grid-template-columns:175px minmax(0,1fr)}
nav{background:#15181d;border-right:1px solid #343840;padding:8px 10px}
nav small{display:block;margin:10px 12px 6px}
nav button{display:flex;align-items:center;width:100%;text-align:left;margin-bottom:2px;gap:10px;background:none;border-color:transparent}
nav button[aria-pressed=true]{background:#29394a;color:#b5ddff;border-color:#496581}
nav button span{margin-left:auto;font-size:10px;color:#91c4ee}
i{width:7px;height:7px;border-radius:50%;background:#464d59}
i.assigned{background:#ebbb61}
i.live{background:#49dda5;box-shadow:0 0 7px #47ffab6b}
section{padding:21px 25px 14px}
.state{padding:3px 10px;font-size:12px;background:#333842;border-radius:15px;color:#bdc6d4}
.state.live{color:#5de5b2;background:#14392e}
.signal,.help{font-size:12px;color:#9faaba;margin:6px 0}
.meter{height:4px;margin:11px 0 8px;background:#090c10;border-radius:6px;overflow:hidden}
.meter div{height:100%;background:#44e3aa}
.field{justify-content:space-between;margin:7px 0 3px}
label,.field{color:#c4cbd5;font-size:13px}
section select{width:100%;margin:5px 0;display:block;background:#101216}
.pair{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:12px;margin-top:11px}
.tracks{gap:6px}
.tracks label{flex:1;position:relative}
.tracks input{position:absolute;opacity:0}
.tracks b{display:block;padding:6px;text-align:center;background:#101216;border:1px solid #414753;border-radius:6px;cursor:pointer}
.tracks input:checked+b{background:#293f54;border-color:#6588aa;color:#b3defc}
.tracks input:focus-visible+b{outline:2px solid #fff}
.checks{margin:10px 0;flex-wrap:wrap}
.checks label{display:flex;align-items:center;gap:6px;cursor:pointer}
.checks input{accent-color:#80c5ff}
.checks button{margin-left:auto}
.warning{font-size:12px;color:#ffc480;margin:6px 0}
.metrics{color:#a4b3c8;font-variant-numeric:tabular-nums}
p[role=status]{font-size:12px;color:#6deaba}
footer{border-top:1px solid #343840}
.apply{margin-left:auto;background:#acd9fb;color:#102538;border:0;font-weight:700}
.apply:hover:not(:disabled){background:#cce9ff}
@media(max-width:590px){.body{grid-template-columns:1fr}nav{display:flex;overflow:auto;gap:4px}nav small{display:none}nav button{width:auto;white-space:nowrap}header,footer,section{padding:12px}.checks{gap:6px}}
</style>
