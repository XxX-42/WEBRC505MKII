<template>
  <div ref="scene" class="cable-scene" data-testid="wiring-scene"
    @pointermove="movePointer" @pointerup="releasePointer" @pointercancel="cancelPointer" @lostpointercapture.self="cancelPointer">
    <section id="rc505-cable-table" class="cable-table" :style="{ '--strip-height': stripHeight + 'px', height: deskHeight + 'px', '--desk': 'url(' + assetRoot + 'graphite-desk.png)' }" :aria-label="words.table">
      <button data-testid="wiring-toggle" class="desk-reveal" type="button"
        aria-controls="rc505-cable-table" :aria-expanded="!collapsed" @click="toggleDesk">
        <span>{{ collapsed ? words.expand : words.collapse }}
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </button>
      <div v-show="!collapsed" class="table-toolbar">
        <div>
          <h2>{{ words.table }}</h2>
          <p class="wiring-status" role="status" aria-live="polite">{{ message || words.instructions }}</p>
        </div>
        <nav class="routing-buttons" :aria-label="isChinese ? '设备设置' : 'Device settings'">
          <button type="button" data-testid="desk-audio" @click="emit('configure','audio')">{{ isChinese ? '音频路由' : 'Audio routing' }}</button>
          <button type="button" data-testid="desk-midi" @click="emit('configure','midi')">MIDI</button>
        </nav>
        <form class="cable-stock" @submit.prevent="addCable">
          <select v-model="selectedType" :aria-label="words.type">
            <option v-for="type in typeIds" :key="type" :value="type">{{ cableLabel(type) }}</option>
          </select>
          <button type="submit">{{ words.add }}</button>
        </form>
      </div>
      <Rc505PowerStrip v-show="!collapsed" :enabled="mains" :zh="isChinese"
        :picking="!!drag && activeCable?.type === 'dc'" :connected="adapterConnected"
        @toggle="toggleMains" @plug="plugAdapter" />
      <Rc505DeskDevices v-show="!collapsed" :zh="isChinese" :occupied="occupied"
        :pedal-connected="pedalConnected" :collapsed="collapsed"
        :endpoint-state="endpointState" @configure="emit('configure',$event)" @grab="fromDevice" />
      <span v-for="(cable,index) in visibleCables" :key="cable.id" v-show="!collapsed && !cable.ends.some(tip => tip.portId)" class="stock-label"
        :style="{left: (index % 4 * 375 + 205) + 'px', top: labelTop(index) + 'px', lineHeight: labelHeight + 'px'}">
        {{ cableLabel(cable.type) }}
      </span>
    </section>
    <slot :dc-connected="supplied" />
    <canvas ref="shadowCanvas" class="cable-shadows" :width="panelWidth" :height="Math.ceil(deskHeight + 138)" aria-hidden="true"></canvas>
    <canvas ref="wireCanvas" class="cable-bodies" :width="panelWidth * density" :height="Math.ceil((deskHeight + 138) * density)" aria-hidden="true"></canvas>

    <template v-for="(cable,index) in visibleCables" :key="cable.id">
      <button v-for="end in endIndexes" :key="end" class="plug-tip"
        v-show="!collapsed || rearConnected(cable,end)" :disabled="collapsed"
        :class="{ moving: isMoving(cable,end), engaged: poseName(cable,end)==='inserted' }"
        :data-cable="cable.type" :data-cable-id="cable.id" :data-end="end"
        :data-connected-port="cable.ends[end].portId || undefined"
        :data-plug-pose="poseName(cable,end)"
        :aria-label="headLabel(cable,end)"
        :aria-pressed="isMoving(cable,end)"
        :style="headStyle(poses[index]![end])"
        type="button" @pointerdown="grabPointer($event,cable,end)" @click="grabKeyboard($event,cable,end)"
        @keydown.delete.prevent="removeEnd(cable,end)" @keydown.backspace.prevent="removeEnd(cable,end)">
        <img :src="assetRoot + poses[index]![end].artwork + '.png'" alt="" draggable="false">
        <span class="plug-contact" aria-hidden="true"></span>
      </button>
    </template>

    <template v-if="drag">
      <button v-for="port in targets" :key="port.id" type="button" class="desk-port"
        :class="{ target: hovered?.id === port.id, invalid: portIssue(port), keyboard: drag.pointerId === null }"
        :data-wiring-port="port.id" :data-port-issue="portIssue(port) || undefined"
        :aria-label="localizedPort(port) + (portIssue(port) ? ' · ' + words[portIssue(port)!] : '')"
        :style="{left: port.x + 'px',top: portY(port) + 'px',width: port.radius * 2 + 'px',height: port.radius * 2 + 'px'}"
        @focus="keyboardPort = port.id" @click="connectFromKeyboard(port)" @keydown.left.prevent="stepPort(port,-1)"
        @keydown.right.prevent="stepPort(port,1)" @keydown.up.prevent="changeSide(true)" @keydown.down.prevent="changeSide(false)" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue';
import { AudioEngine } from '../../audio/AudioEngine';
import { connectedLinks, memoryWiring, restoreCables } from '../../composables/rc505MemoryWiring';
import { previewMemoryWiring, useRc505Memory } from '../../composables/useRc505Memory';
import Rc505PowerStrip from './Rc505PowerStrip.vue';
import Rc505DeskDevices from './Rc505DeskDevices.vue';
import { outlets, powerPatch, restorePower, readPower, savePower } from './rc505PowerStrip';
import { useUiLanguage } from '../../composables/useUiLanguage';
import seatedArtwork from './rc505SeatedArtwork.json';
import { cableRowHeight, cableType, cableTypes, connectionIssue, createCable, paintCable, panelWidth, plugDimensions, patchPorts,
  isDeskPort, peripheralHeight,
  type CableTypeId, type DeskCable, type EndIndex, type PlugPose, type Point, type Port, type EndpointState } from './rc505CableDesk';

const { language } = useUiLanguage();
const copy = {
  zh: {
    expand: '展开接线', collapse: '收起接线', table: '桌面接线', instructions: '点击设备设置，拖动插孔或线头接线。空格拾取，方向键选口，Enter 插入，Delete 拔出，Esc 取消。',
    type: '线材类型', add: '添加线材', wrong: '插头与接口不匹配', occupied: '接口已占用',
    direction: '请选择另一方向的接口', ready: '松手插入', unplugged: '已拔出', cancelled: '已取消接线', picked: '选择插口或放回桌面',
    end: '端', seated: '已插入', onDesk: '桌面',
  },
  en: {
    expand: 'Expand wiring desk', collapse: 'Collapse wiring desk', table: 'Wiring desk', instructions: 'Click gear to configure. Drag a socket or plug. Space picks up, arrows select, Enter connects, Delete unplugs, Esc cancels.',
    type: 'Cable type', add: 'Add cable', wrong: 'Plug does not fit', occupied: 'Jack is occupied',
    direction: 'Use a jack with the opposite direction', ready: 'Ready to connect', unplugged: 'Disconnected', cancelled: 'Wiring cancelled', picked: 'Choose a jack or return to the desk',
    end: 'end', seated: 'Connected', onDesk: 'On desk',
  },
} as const;
const isChinese = computed(() => language.value === 'zh-CN');
const words = computed(() => copy[isChinese.value ? 'zh' : 'en']);
const typeIds = Object.keys(cableTypes) as CableTypeId[];
const seatedKinds = {
  xlr: 'xlr', ts: 'ts', trs: 'trs', phones: 'phones', control: 'control', midi: 'din', usb: 'usb-b', dc: 'dc',
} satisfies Record<CableTypeId,keyof typeof seatedArtwork>;
const endIndexes = [0,1] as const;
const assetRoot = import.meta.env.BASE_URL + 'rc505-wiring/';
const seatedRoot = 'seated/overhead/';
const scene = ref<HTMLElement | null>(null);
const wireCanvas = ref<HTMLCanvasElement | null>(null);
const shadowCanvas = ref<HTMLCanvasElement | null>(null);
const density = Math.min(2, Math.ceil(window.devicePixelRatio));
const mode = AudioEngine.getInstance().getMode();
const wiring = memoryWiring[mode];
const initialPower = readPower();
const mains = ref(initialPower.enabled);
const cables = ref(restorePower(restoreCables(wiring.capture()), initialPower));
const power = computed(() => powerPatch(cables.value, mains.value));
const supplied = computed(() => mains.value && power.value.leads.some(lead => lead.dc && lead.outlet));
const adapterConnected = computed(() => power.value.leads.some(lead => lead.outlet));
watch(power, (value, previous) => {
  if (JSON.stringify(value) !== JSON.stringify(previous)) savePower(value);
}, { flush: 'sync' });
const occupied = computed(() => new Set(cables.value.flatMap(c => c.ends.flatMap(e => e.portId ? [e.portId] : []))));
const selectedType = ref<CableTypeId>('ts');
const emit = defineEmits<{ toggle: []; configure: [id: string]; links: [value: ReturnType<typeof connectedLinks>] }>();
const props = defineProps<{ collapsed: boolean; endpointState?: Record<string, EndpointState> }>();
const links = computed(() => connectedLinks(cables.value));
const pedalConnected = computed(() => links.value.some(({type,a,b}) => type === 'control'
  && ((a === 'ctl-exp' && b === 'desk-pedal') || (a === 'desk-pedal' && b === 'ctl-exp'))));
watch(links, wiring.update, { flush: 'sync' });
watch(links, next => emit('links', next), { immediate: true });
const collapsed = computed(() => props.collapsed);
const labelTop = (index: number) => Math.floor(index / 4) * cableRowHeight + 229 + peripheralHeight;
const labelHeight = 17;
const stripHeight = 52 / 3;
const deskBottomGap = 24.5;
// A direct patch can require a second cable of the same kind. Fully connected
// cables use no shelf space, so their arrival must not push the sockets away.
const fullHeight = computed(() => {
  let last = typeIds.length - 1;
  cables.value.forEach((cable, index) => {
    if (cable.ends.some(end => !end.portId)) last = Math.max(last, index);
  });
  return labelTop(last) + labelHeight + deskBottomGap;
});
const deskHeight = computed(() => collapsed.value ? stripHeight : fullHeight.value);
const lastMessage = ref('');
const keyboardPort = ref<string | null>(null);
const textures = new Map<string,HTMLImageElement>();
let frame: number | null = null;

interface Drag {
  cableId: number;
  end: EndIndex;
  pointerId: number | null;
  origin: Point;
  point: Point;
  moved: boolean;
  preview?: DeskCable;
  source?: Port;
}

const drag = ref<Drag | null>(null);
const visibleCables = computed(() => {
  const preview = drag.value?.preview;
  if (!preview) return cables.value;
  const result = [...cables.value];
  result[preview.id - 1] = preview;
  return result;
});
const activeCable = computed(() => visibleCables.value.find(cable=>cable.id===drag.value?.cableId));
const isAdapter = (cable: DeskCable, end: EndIndex) => cable.type === 'dc' && end === 1;
const rearConnected = (cable: DeskCable, end: EndIndex) => !!cable.ends[end].portId && !isDeskPort(cable.ends[end].portId) && !isAdapter(cable,end);
const targets = computed(() => activeCable.value && drag.value && isAdapter(activeCable.value, drag.value.end) ? outlets : patchPorts);
const portY = (port: Port) => port.type === 'mains' || isDeskPort(port.id)
  ? port.y + (collapsed.value ? deskHeight.value - fullHeight.value : 0) : deskHeight.value + port.y;
const lookupPort = (id: string | null) => (id?.startsWith('ac-') ? outlets : patchPorts).find(p => p.id === id);
const localizedPort = (port: Port) => isChinese.value && port.zhLabel ? port.zhLabel : port.label;
function reportPower(): void {
  const [zh,en] = !mains.value ? ['插线板已关闭','Power strip off']
    : supplied.value ? ['DC IN 已供电','DC IN powered']
    : power.value.leads.some(lead => lead.dc) ? ['请将同一根电源线的适配器插入插线板','Connect the matching adapter to the power strip']
    : ['请接入 DC IN','Connect DC IN'];
  lastMessage.value = isChinese.value ? zh : en;
}
function toggleMains(): void {
  mains.value = !mains.value;
  reportPower();
}
function plugAdapter(port: Port): void {
  if (drag.value) return;
  const free = cables.value.filter(c => c.type === 'dc' && !c.ends[1].portId);
  const cable = free.find(c => c.ends[0].portId) ?? free[0];
  if (!cable || connectionIssue(cables.value, cable, 1, port)) return;
  cable.ends[1].portId = port.id;
  reportPower();
}
const hovered = computed(() => {
  const current = drag.value;
  if (!current) return;
  if (current.pointerId === null) return targets.value.find(port=>port.id===keyboardPort.value);
  if (!current.moved) return;
  const distance = (port: Port) => Math.hypot(port.x-current.point.x,portY(port)-current.point.y);
  return targets.value.reduce<Port | undefined>((nearest,port) =>
    distance(port) <= port.radius+5 && (!nearest || distance(port)<distance(nearest)) ? port : nearest,undefined);
});

const message = computed(() => {
  const port = hovered.value;
  const issue = port && portIssue(port);
  if (port) return localizedPort(port) + ' · ' + (issue ? words.value[issue] : words.value.ready);
  return drag.value ? words.value.picked : lastMessage.value;
});

function cableLabel(type:CableTypeId): string {
  return cableType(type).label[isChinese.value ? 0 : 1];
}
function portIssue(port:Port) {
  const current=drag.value, cable=activeCable.value;
  return current && cable ? connectionIssue(cables.value,cable,current.end,port) : null;
}
function isMoving(cable:DeskCable,end:EndIndex): boolean {
  return drag.value?.cableId===cable.id && drag.value.end===end;
}
function headLabel(cable:DeskCable,end:EndIndex): string {
  const port=lookupPort(cable.ends[end].portId);
  return [cableLabel(cable.type),end===0?'A':'B',words.value.end,port ? localizedPort(port) : words.value.onDesk].join(' ');
}
function poseName(cable:DeskCable,end:EndIndex): string {
  if (isMoving(cable,end) && (drag.value?.moved || drag.value?.pointerId===null)) {
    return hovered.value && !portIssue(hovered.value) ? 'aligning' : cable.ends[end].portId ? 'withdrawing' : 'dragging';
  }
  return cable.ends[end].portId ? 'inserted' : 'resting';
}

function pose(cable:DeskCable,end:EndIndex): PlugPose {
  const {width,height}=plugDimensions(cable,end);
  const freeArt={width,height,anchor:height,artwork:cableType(cable.type).plugs[end]};
  const state=poseName(cable,end);
  if (isAdapter(cable,end) && (state === 'inserted' || state === 'aligning')) {
    const port = state === 'aligning' ? hovered.value! : lookupPort(cable.ends[end].portId)!;
    const y = port.y + (collapsed.value ? deskHeight.value - fullHeight.value : 0);
    return {width:60, height:80, anchor:46, artwork:'power-strip/adapter', x:port.x, y, angle:180};
  }
  if (state==='aligning' && hovered.value) {
    const target=hovered.value;
    if (isDeskPort(target.id)) return {...freeArt,x:target.x,y:portY(target)+6,angle:180};
    return {...freeArt,x:target.x,y:deskHeight.value+target.y-Math.max(7,target.radius*0.38),angle:0};
  }
  if (isMoving(cable,end) && drag.value?.moved) {
    return {...freeArt,...drag.value.point,angle:0};
  }
  // Keep loose ends in desk coordinates. Folding only clips the existing curves.
  const stored=cable.ends[end];
  const tip=collapsed.value ? {...stored, y:stored.y + deskHeight.value - fullHeight.value} : stored;
  const port=lookupPort(tip.portId);
  if (state==='inserted' && port) {
    const artwork=seatedKinds[cable.type];
    const onPeripheral=isDeskPort(port.id);
    const diameter=onPeripheral ? port.radius * (cable.type === 'phones' ? 1.32 : 1.85) : seatedArtwork[artwork].diameter;
    const rise=onPeripheral ? 23 : seatedArtwork[artwork].rise;
    return {
      width:diameter, height:diameter, anchor:diameter / 2, rise,
      artwork:seatedRoot+artwork, x:port.x, y:portY(port), angle:0, onPeripheral,
    };
  }
  const otherPort = cable.ends[end === 0 ? 1 : 0].portId;
  const other = lookupPort(otherPort);
  if (other) {
    const dx = other.x - tip.x;
    const dy = portY(other) - (other.type === 'mains' || isDeskPort(other.id) ? -72 : 125) - tip.y;
    // Leave slack when the plug is too close to turn directly toward the socket.
    const angle = Math.hypot(dx,dy) > height + 78
      ? Math.atan2(dx, -dy) * 180 / Math.PI
      : (tip.x < panelWidth / 2 ? 50 : -50);
    return {...freeArt,...tip,angle};
  }
  return {...freeArt,...tip};
}

const poses=computed(()=>visibleCables.value.map(cable=>[pose(cable,0),pose(cable,1)] as const));

function headStyle(pose:PlugPose) {
  return {
    width: pose.width+'px',height: pose.height+'px',left:(pose.x-pose.width/2)+'px',
    top: (pose.y-pose.anchor)+'px',transform: 'rotate('+pose.angle+'deg)',transformOrigin:'50% var(--plug-anchor)',
    '--plug-anchor': pose.anchor+'px',
  };
}

function localPoint(event:PointerEvent): Point {
  const rect=scene.value!.getBoundingClientRect();
  const scale=rect.width/panelWidth;
  return {x:(event.clientX-rect.left)/scale,y:(event.clientY-rect.top)/scale};
}

function grabPointer(event:PointerEvent,cable:DeskCable,end:EndIndex):void {
  if (event.button!==0 || drag.value || !scene.value) return;
  const point=localPoint(event);
  drag.value={cableId:cable.id,end,pointerId:event.pointerId,origin:point,point,moved:false};
  scene.value.setPointerCapture(event.pointerId);
}

// Preview a direct device-to-panel drag without writing transient links to
// Memory or opening a device. Commit both tips together on a valid drop.
function fromDevice(event:PointerEvent|null,port:Port):void {
  if ((event && event.button !== 0) || drag.value || occupied.value.has(port.id) || !scene.value) return;
  const type = typeIds.find(id=>cableType(id).ports[1].includes(port.type) && (port.type !== 'audio-in' || id==='trs'));
  if (!type) return;
  const free = cables.value.find(c=>c.type===type && c.ends.every(t=>!t.portId));
  const preview = createCable(type, free?.id ?? cables.value.length+1, (free?.id ?? cables.value.length+1)-1);
  preview.ends[1].portId=port.id;
  const point = event ? localPoint(event) : {x:port.x,y:port.y};
  drag.value={cableId:preview.id,end:0,pointerId:event?.pointerId ?? null,point,origin:point,moved:false,source:port,preview};
  if (event) scene.value.setPointerCapture(event.pointerId);
  else {
    const first = targets.value.find(candidate=>!portIssue(candidate));
    if (first) focusPort(first);
    else { finish(); lastMessage.value=words.value.occupied; }
  }
}

let panFrame:number | undefined;
function stopPanning() {
  if (panFrame !== undefined) cancelAnimationFrame(panFrame);
  panFrame=undefined;
}

// Keep the far socket reachable even with the desk zoomed beyond the viewport.
function panAtEdge(event: PointerEvent) {
  stopPanning();
  const viewport = scene.value?.closest<HTMLElement>('.classic-viewport');
  if (!viewport) return;
  const box = viewport.getBoundingClientRect();
  const step = (n:number, min:number, max:number) =>
    n < min+30 ? -12 : n > max-30 ? 12 : 0;
  const dx = step(event.clientX,box.left,box.right);
  const dy = step(event.clientY,box.top,box.bottom);
  if (!dx && !dy) return;
  const pan = () => {
    const current = drag.value;
    if (!current || current.pointerId!==event.pointerId || !scene.value) return;
    const x = viewport.scrollLeft, y = viewport.scrollTop;
    viewport.scrollBy(dx,dy);
    if (x === viewport.scrollLeft && y === viewport.scrollTop) return;
    drag.value={ ...current, point:localPoint(event) };
    panFrame=requestAnimationFrame(pan);
  };
  panFrame=requestAnimationFrame(pan);
}

function movePointer(event:PointerEvent):void {
  const current=drag.value;
  if (!current || current.pointerId!==event.pointerId) return;
  const point=localPoint(event);
  const moved=current.moved || Math.hypot(point.x-current.origin.x,point.y-current.origin.y)>4;
  if (moved) {
    drag.value={...current,point,moved};
    if (event.type==='pointermove') panAtEdge(event);
  }
}

function finish():void {
  stopPanning();
  const pointerId=drag.value?.pointerId;
  drag.value=null;
  keyboardPort.value=null;
  if (pointerId!=null && scene.value?.hasPointerCapture(pointerId)) scene.value.releasePointerCapture(pointerId);
}

function returnFocus(cableId:number,end:EndIndex):void {
  void nextTick(()=>scene.value?.querySelector<HTMLElement>('[data-cable-id="'+cableId+'"][data-end="'+end+'"]')?.focus({preventScroll:true}));
}

function connect(port:Port):void {
  const current=drag.value, cable=activeCable.value;
  if(!current || !cable) return;
  const issue=portIssue(port);
  if(!issue) {
    cable.ends[current.end].portId=port.id;
    if (current.preview) cables.value[cable.id-1]=cable;
  }
  lastMessage.value=localizedPort(port)+' · '+(issue ? words.value[issue] : words.value.seated);
  if (!issue && cable.type === 'dc') reportPower();
  finish();
  if(current.pointerId===null) returnFocus(current.cableId,current.end);
}

function releasePointer(event:PointerEvent):void {
  const current=drag.value, cable=activeCable.value;
  if(!current || !cable || current.pointerId!==event.pointerId) return;
  movePointer(event);
  if (!drag.value?.moved) {
    finish();
    if (current.source) fromDevice(null,current.source);
    return;
  }
  const target=hovered.value;
  if (target) {connect(target);return;}
  const {x,y}=localPoint(event);
  if(!current.preview && x>=0 && x<=panelWidth && y>=102+peripheralHeight && y<=deskHeight.value){
    const tip=cable.ends[current.end];
    Object.assign(tip,{x:Math.max(46,Math.min(panelWidth-46,x)),y:Math.max(150,y),angle:current.end===0?68:-72,portId:null});
    lastMessage.value=words.value.unplugged;
  }else{
    lastMessage.value=words.value.cancelled;
  }
  finish();
}

function cancelPointer(event:PointerEvent):void {
  if(drag.value?.pointerId!==event.pointerId) return;
  lastMessage.value=words.value.cancelled;
  finish();
}

function grabKeyboard(event:MouseEvent,cable:DeskCable,end:EndIndex):void {
  if(event.detail!==0 || drag.value) return;
  const point=pose(cable,end);
  drag.value={cableId:cable.id,end,pointerId:null,origin:point,point,moved:false};
  const port=targets.value.find(port=>!portIssue(port)) ?? targets.value[0]!;
  focusPort(port);
}

function focusPort(port:Port):void {
  keyboardPort.value=port.id;
  void nextTick(()=>scene.value?.querySelector<HTMLElement>('[data-wiring-port="'+port.id+'"]')?.focus());
}

function stepPort(port:Port,delta:number):void {
  if(drag.value?.pointerId!==null) return;
  const ports = targets.value;
  focusPort(ports[(ports.indexOf(port)+delta+ports.length)%ports.length]!);
}

function changeSide(external:boolean):void {
  if (drag.value?.pointerId!==null) return;
  const port=targets.value.find(item=>isDeskPort(item.id)===external && !portIssue(item));
  if(port) focusPort(port);
}

function connectFromKeyboard(port:Port):void {
  if(drag.value?.pointerId===null) connect(port);
}

function removeEnd(cable:DeskCable,end:EndIndex):void {
  if(!cable.ends[end].portId || drag.value) return;
  cable.ends[end].portId=null;
  lastMessage.value=words.value.unplugged;
}

function onEscape(event:KeyboardEvent):void {
  const current=drag.value;
  if(event.key!=='Escape' || !current) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  lastMessage.value=words.value.cancelled;
  finish();
  if(current.source) scene.value?.querySelector<HTMLElement>('[data-desk-port="'+current.source.id+'"]')?.focus();
  else if(current.pointerId===null) returnFocus(current.cableId,current.end);
}

function onBlur():void {
  if(!drag.value) return;
  lastMessage.value=words.value.cancelled;
  finish();
}

async function toggleDesk(event: MouseEvent): Promise<void> {
  const opening = collapsed.value;
  emit('toggle');
  if (opening && event.detail === 0) {
    await nextTick();
    scene.value?.querySelector<HTMLSelectElement>('.cable-stock select')?.focus();
  }
}

watch(collapsed, hidden => {
  if (hidden) onBlur();
});

async function addCable():Promise<void> {
  if(drag.value) return;
  const cable=createCable(selectedType.value,cables.value.length+1,cables.value.length);
  cables.value.push(cable);
  await nextTick();
  scene.value?.querySelector<HTMLElement>('[data-cable-id="'+cable.id+'"][data-end="0"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
}

function redraw():void {
  if(frame!==null) return;
  frame=requestAnimationFrame(()=>{
    frame=null;
    const ctx=wireCanvas.value?.getContext('2d');
    const shadows=shadowCanvas.value?.getContext('2d');
    if(!ctx || !shadows) return;
    shadows.clearRect(0,0,panelWidth,deskHeight.value+138);
    ctx.setTransform(density,0,0,density,0,0);
    ctx.clearRect(0,0,panelWidth,deskHeight.value+138);
    poses.value.forEach(([a,b],index)=>{
      const cable=visibleCables.value[index]!;
      if (collapsed.value && !endIndexes.some(end => rearConnected(cable,end))) return;
      paintCable(ctx,shadows,cable,a,b,textures,!cable.ends.some(end=>end.portId) && drag.value?.cableId!==cable.id);
    });
  });
}

watchEffect(()=>{ poses.value; deskHeight.value; if(wireCanvas.value) redraw(); },{flush:'post'});
// The runtime adopts the patch before FX hydration and slot persistence
// finish. Present the recalled cables only once that transaction settles.
const memory = useRc505Memory();
let pendingPatch: typeof wiring.recalled.value | undefined;
function displayPatch() {
  if (!pendingPatch || memory.state.busy) return;
  const links = pendingPatch;
  pendingPatch = undefined;
  finish();
  lastMessage.value = '';
  cables.value = restorePower(restoreCables(links), power.value);
}
watch(wiring.recalled, links => { pendingPatch = links; displayPatch(); }, { flush: 'sync' });
watch(() => memory.state.busy, displayPatch, { flush: 'sync' });

onMounted(()=>{
  void previewMemoryWiring(mode);
  new Image().src = assetRoot + 'power-strip/adapter.png';
  for(const asset of Object.keys(seatedArtwork)) new Image().src=assetRoot+seatedRoot+asset+'.png';
  for(const style of ['braid','blue','digital','power']) {
    const image=new Image();
    image.onload=redraw;
    image.src=assetRoot+'jacket-'+style+'.png';
    textures.set(style,image);
  }
  window.addEventListener('keydown',onEscape,true);
  window.addEventListener('blur',onBlur);
});
onUnmounted(()=>{
  stopPanning();
  if(frame!==null) cancelAnimationFrame(frame);
  textures.forEach(image=>{image.onload=null;});
  window.removeEventListener('keydown',onEscape,true);
  window.removeEventListener('blur',onBlur);
});
</script>

<style scoped>
.cable-scene { position: relative; width: 1520px; }
.cable-table {
  position: relative;
  box-sizing: border-box;
  color: #f0f3fa;
  border-radius: 21px 21px 0 0;
  background: radial-gradient(ellipse at 28% 8%, #b7c7de1a, #0c101926 75%), var(--desk) center / cover #292a2e;
  box-shadow: inset 0 1px 1px #787f8f55, inset 0 -12px 24px #11141a90;
}
.desk-reveal {
  position: absolute;
  inset: 0 0 auto;
  border-radius: inherit;
  height: var(--strip-height);
  z-index: 6;
  display: grid;
  place-items: center;
  width: 100%;
  padding: 0;
  border: 0;
  background: linear-gradient(180deg, #83c9ff18, #83c9ff06);
  box-shadow: inset 0 1px #a4d5ff66;
  color: #e4f2ff;
  font: 600 13px/1 var(--font-hardware);
  cursor: pointer;
  opacity: .5;
}
.desk-reveal[aria-expanded="true"] svg { transform: rotate(180deg); }
.desk-reveal span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding-inline: 20px;
  background: linear-gradient(90deg, transparent, #101820ed 18% 82%, transparent);
  text-shadow: 0 1px 2px #000;
}
.desk-reveal:is(:hover, :focus-visible, :active) { opacity: 1; }
.desk-reveal:focus-visible { outline: 2px solid #79caff; outline-offset: -2px; }
@media (prefers-reduced-motion: no-preference) {
  .desk-reveal { transition: opacity 130ms ease-out; }
}
.table-toolbar {
  position: relative;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 18px 34px 0;
  pointer-events:none;
  gap: 9px;
}
.table-toolbar > div { margin-right: auto; max-width:600px; }
.table-toolbar h2 { font-size: 21px; margin: 0 0 5px; }
.table-toolbar p { margin: 0; color: #bdc6d8; font-size: 13px; line-height: 16px; }
.cable-stock, .routing-buttons { pointer-events:auto; display:flex; align-items:center; gap: 9px; }
.routing-buttons { padding-right:13px; margin-right:4px; border-right:1px solid #81889988; }
.cable-stock :is(button,select), .routing-buttons button {
  display: inline-block;
  border: 1px solid #6f7889;
  border-radius: 5px;
  background: #202633;
  padding: 7px 10px;
  color: #f1f4fa;
  font: inherit;
  font-size: 13px;
  text-decoration: none;
}
.cable-stock button, .routing-buttons button { cursor:pointer; }
.cable-stock button:hover, .routing-buttons button:hover { color:#d7f0ff; background:#354354; }
.stock-label {
  position: absolute;
  z-index: 5;
  text-shadow: 0 1px 3px #090a0e, 0 0 5px #090a0e;
  color: #ccd3e0;
  font-size: 13px;
  transform: translateX(-50%);
  white-space: nowrap;
  pointer-events: none;
}
.cable-shadows, .cable-bodies { position:absolute; inset:0 auto auto 0; width:100%; pointer-events:none; }
.cable-shadows { z-index:2; filter:blur(2px); }
.cable-bodies { z-index:4; }
.plug-tip {
  position: absolute;
  padding: 0;
  border: 0;
  background: transparent;
  overflow: hidden;
  z-index: 5;
  touch-action: none;
  user-select: none;
  cursor: grab;
  filter: drop-shadow(1px 2px 2px #0a0b10aa);
}
.plug-tip[data-cable="dc"][data-end="1"]:is(.engaged,[data-plug-pose="aligning"]) { z-index:5; }
.plug-tip[data-cable="dc"][data-end="1"]:is(.engaged,[data-plug-pose="aligning"]) img { rotate:180deg; }
.plug-tip.moving { z-index: 8; cursor:grabbing; }
.plug-tip:disabled { opacity: 1; cursor: default; }
.plug-tip.engaged {
  z-index:3;
  overflow:visible;
  filter:drop-shadow(1px 2px 2px #040409cc);
}
@media (prefers-reduced-motion:no-preference) {
  .plug-tip.engaged img { animation:seat-plug 150ms ease-out; }
}
@keyframes seat-plug {
  from { transform:scale(1.18); }
  to { transform:scale(1); }
}
.plug-tip img { display: block; width:100%;height:100%; pointer-events:none; }
.plug-contact { position:absolute; left:50%; top:var(--plug-anchor); width:0; height:0; pointer-events:none; }
.plug-tip:focus-visible { outline: 2px solid #8dd4ff; outline-offset: 3px; overflow: visible; }
.plug-tip.engaged:focus-visible { border-radius: 40%; }
.desk-port {
  position: absolute;
  transform: translate(-50%,-50%);
  z-index: 7;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background:transparent;
  pointer-events:none;
}
.desk-port.keyboard { pointer-events:auto; cursor:pointer; }
.desk-port::before {
  content: '';
  position: absolute;
  inset: -1px;
  border: 1px solid #9bdcbc80;
  border-radius: 50%;
  background:#69cc9a25;
}
/* Keep the touch target generous while outlining only the barrel opening. */
.desk-port[data-wiring-port="dc-in"]::before { inset: 5px; }
.desk-port.invalid::before { border-color: #f4a79580; background:#ed816b25; }
.desk-port.target::before { box-shadow: 0 0 0 2px #a6ebbc; }
.desk-port.invalid.target::before { box-shadow: 0 0 0 2px #f4a795; }
</style>
