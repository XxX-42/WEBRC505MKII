<template>
  <div class="equipment" :style="{ '--peripherals': 'url(' + atlas + ')' }">
    <div v-for="device in devices" :key="device.id" class="peripheral"
      :style="{ left: device.x + 'px' }" :data-state="device.state" :data-wired="device.wired">
      <button type="button" class="equipment-body" :data-desk-device="device.id"
        :aria-label="device.description" :title="device.description"
        @pointerdown="pressDevice($event,device.ports)" @pointermove="dragDevice"
        @pointerup="pressed=undefined" @pointercancel="pressed=undefined"
        @click="emit('configure', device.id)">
        <span class="gear" :class="{ pair: device.sprite === 7 }">
          <span v-for="i in device.sprite === 7 ? 2 : 1" :key="i" class="sprite"
            :class="{ wide: [2,8].includes(device.sprite) }"
            :style="{backgroundPosition: (device.sprite % 3 * 50) + '% ' + Math.floor(device.sprite / 3) * 50 + '%'}" />
        </span>
        <span class="legend"><i />{{ device.title }}</span>
        <span class="source" v-if="device.source">{{ device.source }}</span>
        <span v-if="device.level !== undefined" class="meter" aria-hidden="true">
          <i :style="{ transform: 'scaleX(' + device.level + ')' }" />
        </span>
      </button>
      <Rc505DeskPedal v-if="pedalConnected && device.id === 'desk-pedal'" :active="!collapsed" />
      <button v-for="port in device.ports" :key="port.id" type="button"
        :data-desk-port="port.id" :class="['jack',port.type]" :tabindex="occupied.has(port.id) ? -1 : 0"
        :style="{left: (port.x - device.x) + 'px', top: port.y + 'px'}"
        :title="jackLabel(port)" :aria-label="jackLabel(port)"
        @pointerdown="emit('grab', $event, port)" @click="startKeyboard($event,port)">
        <span v-if="device.ports.length === 2" class="side" :class="{ left: port.x < device.x }">
          {{ port.x < device.x ? 'L' : 'R' }}
        </span>
        <i />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import Rc505DeskPedal from './Rc505DeskPedal.vue';
import { deskDevices, type EndpointState, type Port } from './rc505CableDesk';

const props = defineProps<{
  zh: boolean;
  occupied: ReadonlySet<string>;
  pedalConnected: boolean;
  collapsed: boolean;
  endpointState?: Record<string,EndpointState>;
}>();
const emit = defineEmits<{
  configure: [id: string];
  grab: [event: PointerEvent | null, port: Port];
}>();
// Drag the instrument itself to patch its first free jack. A stationary
// click still opens settings, and stereo jacks can be picked individually.
let pressed: { start: PointerEvent; port: Port } | undefined;
function pressDevice(event: PointerEvent, ports: readonly Port[]) {
  const port = ports.find(p => !props.occupied.has(p.id));
  if (!port || event.button !== 0 || !event.isPrimary) return;
  pressed = { start:event, port };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function dragDevice(event: PointerEvent) {
  if (!pressed || pressed.start.pointerId !== event.pointerId || !event.buttons) return;
  const { start, port } = pressed;
  if (Math.hypot(event.clientX-start.clientX,event.clientY-start.clientY) < 5) return;
  pressed = undefined;
  emit('grab',start,port);
}
const atlas = import.meta.env.BASE_URL + 'rc505-wiring/peripherals.png';
const status = {
  online: ['已生效', 'Active'], offline: ['设备离线', 'Offline'],
  pending: ['连接中', 'Connecting'], idle: ['未启用', 'Inactive'],
} as const;
const devices = computed(() => deskDevices.map(device => {
  const locale = props.zh ? 0 : 1;
  const endpoint = props.endpointState?.[device.id];
  const state = endpoint?.state ?? 'idle';
  const title = device.label[locale];
  const wired = device.ports.some(p => props.occupied.has(p.id));
  const source = endpoint?.label ?? '';
  const description = [
    props.zh ? '配置' : 'Configure', title, source,
    wired ? (props.zh ? '已接线' : 'Patched') : '', status[state][locale],
  ].filter(Boolean).join(' · ');
  return { ...device, title, source, description, state, wired,
    level: endpoint?.level === undefined ? undefined : Math.max(0, Math.min(1, endpoint.level)) };
}));
const jackLabel = (port: Port) => props.zh
  ? port.zhLabel + ' · 拖至背板接线，或按空格选择插孔'
  : port.label + ' · Drag to the rear panel or press Space to select a jack';
function startKeyboard(event: MouseEvent, port: Port) {
  if (!event.detail) emit('grab', null, port);
}
</script>

<style scoped>
.equipment { position:absolute; inset:0 0 auto; z-index:1; color:#eef1f8; }
.peripheral { position:absolute; top:0; --led:#676c74; }
.peripheral[data-wired="true"] { --led:#68b5e0; }
.peripheral[data-state="online"] { --led:#52e5ae; }
.peripheral[data-state="offline"] { --led:#ff725d; }
.peripheral[data-state="pending"] { --led:#ffca5c; }
button { color:inherit; background:none; border:none; position:absolute; padding:0; }
button:focus-visible { outline:2px solid #a0daff; outline-offset:2px; }
.equipment-body {
  touch-action:none; left:-64px; width:128px; top:80px; height:119px; cursor:pointer; border-radius:8px;
  display:flex; align-items:center; flex-direction:column;
  font:600 13px/17px var(--font-hardware); text-shadow:0 1px 3px #06070a;
}
.gear {
  display:flex; align-items:center; justify-content:center;
  height:78px; width:100%; filter:drop-shadow(2px 4px 3px #06070ac9);
}
.sprite { display:block; flex:none; width:78px; height:78px; background:var(--peripherals) no-repeat; background-size:300% 300%; }
.sprite.wide { width:105px; height:105px; }
.pair .sprite { width:68px; height:68px; margin-inline:-6px; }
.equipment-body:is(:hover,:focus-visible) { color:#b8e5ff; }
.equipment-body:is(:hover,:focus-visible) .gear { filter:brightness(1.2) drop-shadow(2px 4px 5px #0b0c10); }
.legend { display:flex; align-items:center; gap:6px; }
.legend i { width:6px; height:6px; border-radius:50%; color:var(--led); background:currentColor; box-shadow:0 0 4px currentColor,0 0 0 1px #111; }
.source { width:125px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:#bdc5d6; font:500 11px/15px var(--font-hardware); }
.meter { position:absolute; bottom:5px; width:62px; height:2px; background:#13151a; }
.meter i { display:block; height:100%; transform-origin:left; background:#50e0ae; }
.jack {
  cursor:crosshair; touch-action:none; transform:translate(-50%,-50%); width:34px; height:34px;
  border-radius:50%; display:grid; place-items:center; font-size:10px;
}
.jack i {
  display:block; width:24px; height:24px; border-radius:50%;
  background:radial-gradient(circle,#030406 0 32%,#796e62 36%,#242226 43%,transparent 47%),
    conic-gradient(from 16deg,#ddd6cd,#857870,#231c19,#b99e82,#4e4338,#e3dfd7,#ddd6cd);
  box-shadow:0 0 0 1px #111, 0 2px 3px 1px #06070abf,inset 0 1px 1px #ffffff73;
}
.jack:hover i { outline:2px solid #88ccf6; outline-offset:2px; }
.jack.headphones i { width:19px; height:19px; }
.jack.usb-host i {
  width:29px; height:14px; border-radius:2px; border:2px solid #87868a;
  background:linear-gradient(#0a0b0e 50%,#c7c6be 52% 84%,#17181a 85%);
}
.jack.xlr-out i,.jack.midi-out i {
  width:30px; height:30px;
  background:radial-gradient(circle at 36% 42%,#dab27e 5%,transparent 8%),
    radial-gradient(circle at 64% 42%,#dab27e 5%,transparent 8%),
    radial-gradient(circle at 50% 65%,#dab27e 5%,transparent 8%),
    radial-gradient(#212228 0 51%,#050508 54% 62%,#66676c 65%,#17181a 72%);
}
.jack.midi-out i { background:radial-gradient(circle at 27% 51%,black 5%,transparent 8%),radial-gradient(circle at 73% 51%,black 5%,transparent 8%),
  radial-gradient(circle at 34% 67%,black 5%,transparent 8%),radial-gradient(circle at 66% 67%,black 5%,transparent 8%),
  radial-gradient(circle at 50% 73%,black 5%,transparent 8%),radial-gradient(#212228 0 51%,#050508 54% 62%,#66676c 65%,#17181a 72%); }
.side { position:absolute; left:100%; }
.side.left { right:100%; left:auto; }
</style>
