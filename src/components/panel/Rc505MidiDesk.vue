<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { blankBinding, midiTargets, midiTargetLabel, assignCc, switchTarget, targetMode, type MidiBinding } from '../../audio/deskMidi';
import { midiSystem, useMidiDesk, type MidiDeskProps } from '../../composables/useMidiDesk';
import { useFxPanelState } from '../../composables/useFxPanelState';

const props = defineProps<MidiDeskProps>();
const emit = defineEmits<{ close: [] }>();
const { settings, tr, inputs, connected, ports, bpm, last, error, busy, learning, learned, slotMemory, memoryNumber,
  connect, startLearn, cancelLearn, selectPort, saveBindings } = useMidiDesk(props);

const global = ref(false);
const index = ref(0);
const picking = ref(false);
const draft = ref<MidiBinding>(blankBinding(0));
const bindings = computed(() => global.value ? settings.value.globals : slotMemory.value);
const unsupported = computed(() => !settings.value.expanded && (draft.value.type !== 'cc' || !assignCc(draft.value.number)));
const panic = computed(() => draft.value.type === 'cc' && [120,123].includes(draft.value.number));
const cannotSave = computed(() => learning.value || unsupported.value || panic.value || !Number.isInteger(draft.value.number) || draft.value.number<0 || draft.value.number>127);
const midiPorts = computed(() => {
  const s=settings.value;
  const ids = [s.din,s.usb,...s.extra,draft.value.portId,s.clockPort].filter(Boolean);
  return [...inputs.value, ...[...new Set(ids)].filter(id => !inputs.value.some(p => p.id===id))
    .map(id => ({id,name:tr('离线','Offline')+' · '+id}))];
});
const signal = computed(() => {
  if (error.value) return error.value;
  if (learning.value) return tr('请转动旋钮或踩下踏板…','Turn a knob or press a pedal…');
  if (!ports.value.length && (settings.value.din || settings.value.usb || settings.value.extra.length))
    return tr('请接通 MIDI IN 或 USB 线。','Patch the MIDI IN or USB cable.');
  if (!connected.value.length) return tr('等待 MIDI 输入','Waiting for MIDI input');
  const m = last.value;
  const data = m ? '  ·  CH '+m.channel+'  '+m.type.toUpperCase()+' '+m.number+'  ·  '+m.value : '';
  return tr('已连接 ','Connected ') + connected.value.length + data + (bpm.value ? '  ·  ' + bpm.value.toFixed(1) + ' BPM' : '');
});
function resetDraft() {
  cancelLearn();
  picking.value = false;
  draft.value = { ...(bindings.value[index.value] ?? blankBinding(index.value)) };
}
watch([index,global,bindings,()=>props.open,()=>props.mode], resetDraft,{immediate:true});
watch(()=>settings.value.expanded, value => { if (!value) { global.value=false; resetDraft(); } });
watch(learned,m => {
  if (!m || m.type === 'pc') return;
  draft.value = {...draft.value,type:m.type,portId:m.portId,number:m.number,channel:m.channel,enabled:true};
});
function save(clear=false) {
  cancelLearn();
  if (!clear && cannotSave.value) return;
  const next = [...bindings.value];
  next[index.value] = clear ? blankBinding(index.value) : {...draft.value,enabled:true,locked:global.value && draft.value.locked};
  saveBindings(global.value,next);
  resetDraft();
}
function targetChanged() { draft.value.mode = targetMode(draft.value.target); }
function chooseTarget(target:Element|null):string | undefined {
  if (!target) return;
  if (target.closest('[data-panel-control="output-level"]')) return 'master.level';
  const trackId=target.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
  if (trackId) {
    if (target.closest('[data-panel-control="record-play"]')) return 'track.'+trackId+'.rec';
    if (target.closest('.stop-disc')) return 'track.'+trackId+'.stop';
    if (target.closest('[data-track-control="fx"]')) return 'track.'+trackId+'.fx';
    if (target.closest('[data-testid="track-level-fader"]')) return 'track.'+trackId+'.level';
  }
  const slot=target.closest<HTMLElement>('[data-testid*="-fx-slot-"]')?.dataset.testid?.match(/^(input|track)-fx-slot-([a-d])$/);
  if (slot) return slot[1]+'Fx.'+slot[2]!.toUpperCase()+'.switch';
  const knob = target.closest('.fx-bank-knob');
  if (knob) {
    const path = knob.closest('.fx-bank-input') ? 'input' : 'track';
    return path+'Fx.'+useFxPanelState(path).activeSlot.value+'.knob';
  }
}
function intercept(e:Event) {
  if (!picking.value) return;
  const el=e.target instanceof Element ? e.target:null;
  if (el?.closest('.midi-pick')) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  if (e.type !== 'click') return;
  const target=chooseTarget(el);
  if (!target) return;
  picking.value=false;
  draft.value.target=target;
  targetChanged();
  startLearn();
}
function escape(e:KeyboardEvent) {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (picking.value) picking.value=false;
  else if (learning.value) cancelLearn();
  else emit('close');
}
const captured = ['pointerdown','pointerup','mousedown','mouseup','click','dblclick','auxclick'];
function removeHandlers() {
  captured.forEach(type => window.removeEventListener(type,intercept,true));
  window.removeEventListener('keydown',escape,true);
}
watch(()=>props.open,open => {
  removeHandlers();
  if (open) {
    window.addEventListener('keydown',escape,true);
    captured.forEach(type => window.addEventListener(type,intercept,true));
  }
},{immediate:true});
onBeforeUnmount(removeHandlers);
</script>

<template>
  <Teleport to="body">
    <div v-if="open && picking" class="midi-pick">
      {{ tr('点击轨道按钮、推子或效果器控件','Select a track button, fader or FX control') }}
      <button @click="picking=false">{{tr('取消','Cancel')}}</button>
    </div>
    <div v-else-if="open" class="midi-backdrop" @click.self="emit('close')">
      <section class="midi-desk" data-testid="midi-desk" role="dialog" aria-modal="true" aria-labelledby="desk-midi-title">
        <header>
          <h2 id="desk-midi-title">{{tr('MIDI 输入','MIDI inputs')}}</h2>
          <span class="tag">{{mode==='native' ? tr('本机','Native') : tr('浏览器','Browser')}}</span>
          <button class="close" data-testid="midi-close" :aria-label="tr('关闭','Close')" @click="emit('close')">×</button>
        </header>
        <div class="body">
          <div class="line">
            <select data-testid="midi-mode" v-model="settings.expanded" :aria-label="tr('设备模式','Device mode')">
              <option :value="false">{{tr('严格实机','Hardware ports')}}</option>
              <option :value="true">{{tr('多设备扩展','Extended inputs')}}</option>
            </select>
            <button data-testid="midi-connect" :disabled="busy" @click="connect">
              {{mode === 'browser' ? tr('授权并刷新设备','Allow and scan') : tr('刷新设备','Refresh inputs')}}
            </button>
          </div>
          <div class="pair">
            <label v-for="source in (['din','usb'] as const)" :key="source">
              <span>{{source==='din'?'MIDI IN':'USB MIDI'}} · {{(source==='din'?connectedDin:connectedUsb)?tr('已接线','Wired'):tr('未接线','Unpatched')}}</span>
              <select :data-testid="'midi-'+source" v-model="settings[source]" @change="selectPort">
                <option value="">{{tr('未选择','Not selected')}}</option>
                <option v-for="p in midiPorts" :key="p.id" :value="p.id"
                  :disabled="p.id === settings[source==='din'?'usb':'din']">{{p.name}}</option>
              </select>
            </label>
          </div>
          <div v-if="settings.expanded" class="extras">
            <p>{{tr('电脑 USB 额外输入','Additional USB inputs')}}</p>
            <label v-for="p in midiPorts.filter(x => x.id!==settings.din && x.id!==settings.usb)" :key="p.id">
              <input type="checkbox" v-model="settings.extra" :value="p.id" @change="selectPort">{{p.name}}
            </label>
          </div>
          <div class="signal" :class="{online:connected.length && !error,err:error}" role="status">{{signal}}</div>
          <div class="pair">
            <label>{{tr('时钟来源','Clock source')}}
              <select data-testid="midi-clock" v-model="settings.clockPort">
                <option value="">{{tr('内部','Internal')}}</option>
                <option v-for="p in midiPorts.filter(x=>ports.includes(x.id) || x.id===settings.clockPort)" :key="p.id" :value="p.id">{{p.name}}</option>
              </select>
            </label>
            <label>{{tr('同步范围','Sync')}}
              <select v-model="settings.syncMode" :disabled="!settings.clockPort">
                <option value="all">{{tr('速度与全部启停','Tempo and all transport')}}</option>
                <option value="rhythm">{{tr('速度与节奏启停','Tempo and rhythm')}}</option>
                <option value="tempo">{{tr('仅速度','Tempo only')}}</option>
              </select>
            </label>
          </div>
          <div class="pair">
            <div v-for="role in (['voiceChannel','controlChannel'] as const)" :key="role" class="line">
              <label v-if="role==='voiceChannel'"><input type="checkbox" v-model="midiSystem.notes">{{tr('和声与声码器','Voice FX')}}</label>
              <label v-else><input type="checkbox" v-model="midiSystem.programChange">{{tr('切换存储','Program change')}}</label>
              <select v-model="midiSystem[role]" :aria-label="role==='voiceChannel'?tr('音符通道','Voice channel'):tr('控制通道','Control channel')">
                <option v-for="ch in 16" :key="ch" :value="ch">CH {{ch}}</option>
              </select>
            </div>
          </div>
          <p v-if="midiSystem.notes">{{tr('请将 HRM AUTO (M) 或 OSC VOC (M) 的 MIDI 通道设为音符通道。','Match the MIDI channel on HRM AUTO (M) or OSC VOC (M) to the voice channel.')}}</p>
          <hr>
          <div class="line">
            <h3>{{tr('控制分配','Assignments')}}</h3>
            <select data-testid="midi-scope" v-model="global" :aria-label="tr('保存范围','Scope')">
              <option :value="false">{{tr('存储','Memory')}} {{memoryNumber}}</option>
              <option v-if="settings.expanded" :value="true">{{tr('全局','Global')}}</option>
            </select>
            <label v-if="global"><input type="checkbox" v-model="draft.locked">{{tr('锁定','Lock')}}</label>
          </div>
          <div class="assigns">
            <button v-for="(b,i) in bindings" :key="i" :class="{enabled:b.enabled,selected:i===index}"
              :aria-pressed="i===index" :title="b.enabled?midiTargetLabel(b.target):''" @click="index=i">{{i+1}}</button>
          </div>
          <div class="line">
            <select data-testid="midi-target" v-model="draft.target" :aria-label="tr('控制目标','Target')" @change="targetChanged">
              <option v-for="t in midiTargets" :key="t" :value="t">{{midiTargetLabel(t)}}</option>
            </select>
            <button data-testid="midi-pick" :disabled="learning" @click="picking=true">{{tr('点选面板','Pick control')}}</button>
            <button data-testid="midi-learn" :class="{accent:learning}" @click="learning ? cancelLearn() : startLearn()">{{learning?tr('取消学习','Cancel'):tr('MIDI 学习','MIDI Learn')}}</button>
          </div>
          <div class="line">
            <select v-model="draft.portId" :aria-label="tr('输入端口','Source')">
              <option value="">{{tr('已接通的所有输入','Any active input')}}</option>
              <option v-for="p in midiPorts" :key="p.id" :value="p.id">{{p.name}}</option>
            </select>
            <select v-model="draft.channel" :aria-label="tr('通道','Channel')">
              <option :value="0">{{tr('控制通道','RX CTL')}}</option>
              <option v-for="ch in 16" :key="ch" :value="ch">CH {{ch}}</option>
            </select>
            <select v-model="draft.type" :aria-label="tr('消息','Message')">
              <option value="cc">CC</option>
              <option v-if="settings.expanded || draft.type==='note'" value="note">{{tr('音符','Note')}}</option>
            </select>
            <input type="number" v-model.number="draft.number" min="0" max="127" :aria-label="tr('编号','Number')">
          </div>
          <p v-if="panic" class="warn">{{tr('CC 120、123 用于停止音符，无法分配。','CC 120 and 123 are reserved for releasing notes.')}}</p>
          <p v-else-if="unsupported" class="warn">{{tr('实机分配支持 CC 1–31、64–95。其他消息请切换到多设备扩展。','Hardware assignments use CC 1–31 or 64–95. Use extended mode for other messages.')}}</p>
          <div class="line">
            <label v-if="switchTarget(draft.target)"><input type="checkbox" v-model="draft.mode" true-value="momentary" false-value="toggle">{{tr('按住生效','Momentary')}}</label>
            <span class="grow"></span>
            <button :disabled="learning" @click="save(true)">{{tr('清除分配','Clear')}}</button>
            <button data-testid="midi-apply" class="accent" :disabled="cannotSave" @click="save()">{{tr('应用分配','Apply')}}</button>
          </div>
          <p>{{global ? tr('锁定的全局分配优先，其次为当前存储，最后为普通全局分配。','Locked global → Memory → unlocked global.') : tr('应用后请按 WRITE 将分配保存到当前存储。','Use WRITE after applying to save assignments to this Memory.')}}</p>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.midi-backdrop,.midi-pick { position:fixed; z-index:1200; font:13px/1.45 system-ui,sans-serif; color:#f4f5f7 }
.midi-backdrop { inset:0; display:grid; place-items:center; background:#05070bc4; }
.midi-pick { top:14px; left:50%; transform:translateX(-50%); background:#171c24; border:1px solid #526481; padding:8px 16px; border-radius:10px; display:flex; align-items:center; gap:12px; }
.midi-desk { width:min(546px,calc(100vw - 26px)); max-height:92dvh; display:flex; flex-direction:column; background:#1b1e24; border:1px solid #393e48; border-radius:14px; box-shadow:0 14px 48px #000b; color-scheme:dark; }
header,.line,label { display:flex; gap:8px; align-items:center; min-width:0 }
header { padding:14px 21px; background:#121419; border-radius:14px 14px 0 0; border-bottom:1px solid #343944; }
h2,h3,p { margin:0 }
h2 { font-size:18px }
h3 { font-size:14px; flex:1 }
label { color:#cfd3df }
.tag,p { color:#a4acbf; font-size:12px }
.tag { border:1px solid #383e4d; border-radius:20px; padding:2px 9px }
.body { padding:16px 21px; overflow:auto; display:flex; flex-direction:column; gap:12px }
button,select,input[type=number] { font:inherit; color:#f1f4fa; background:#11141a; border:1px solid #414855; border-radius:6px; padding:6px 9px; min-width:0; height:34px; }
input { accent-color:#59c7ff }
input[type=number] { width:64px }
button { background:#262d37; cursor:pointer; flex-shrink:0 }
button:disabled { opacity:.45; cursor:default }
button:enabled:hover,select:enabled:hover { border-color:#89cfff }
button.close { margin-left:auto; font-size:20px; height:auto; line-height:1; border:none; background:transparent }
.line select:first-child,.grow { flex:1 }
.line { justify-content:space-between }
.pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px }
.pair > label { display:grid; gap:4px; grid-template-columns:minmax(0,1fr) }
.signal { font-size:12px; color:#b5bed0; font-variant-numeric:tabular-nums; }
.signal::before { content:''; display:inline-block; width:7px; height:7px; border-radius:50%; background:currentColor; margin-right:7px }
.online { color:#77deac }
.err,.warn { color:#ffb595 }
.extras { display:flex; flex-wrap:wrap; gap:6px 14px; }
.extras p { width:100% }
hr { width:100%; border:none; border-bottom:1px solid #353a44; margin:2px 0 }
.assigns { display:grid; grid-template-columns:repeat(16,minmax(0,1fr)); gap:3px }
.assigns button { padding:0; height:28px; font-size:12px }
.assigns .enabled { color:#7be4b9 }
.accent,.assigns .selected { background:#21435d; border-color:#63b9eb; color:white }
@media(max-width:500px) { .pair { grid-template-columns:minmax(0,1fr) } .line { flex-wrap:wrap } .line select:first-child { flex-basis:120px } .assigns { grid-template-columns:repeat(8,1fr) } }
</style>
