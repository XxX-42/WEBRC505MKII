<template>
  <div class="power-strip" :class="{ active: selected || picking || connected }"
    :style="{ left: strip.left+'px', top: strip.top+'px', width: strip.width+'px', height: strip.height+'px' }"
    data-testid="power-strip" :data-powered="enabled" @focusout="selected = false">
    <img :src="image" alt="" draggable="false">
    <img v-show="enabled" class="rocker-lit" :src="rocker" alt="" draggable="false">
    <button type="button" role="switch" class="mains-switch" :aria-checked="enabled"
      :aria-label="zh ? '插线板电源' : 'Power strip switch'" :title="zh ? '插线板电源' : 'Power strip switch'"
      @click="selected = true; emit('toggle')"><i /></button>
    <button v-for="(port, i) in outlets" :key="port.id" type="button" class="socket"
      :style="{left:strip.outlets[i]+'px', top:strip.center+'px'}"
      :data-ac-outlet="port.id" :aria-label="label(port)" :title="label(port)"
      @click="selected = true; emit('plug', port)" />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import type { Port } from './rc505CableDesk';
import { strip, outlets } from './rc505PowerStrip';
const props = defineProps<{ enabled: boolean; picking: boolean; connected: boolean; zh: boolean }>();
const emit = defineEmits<{ toggle: []; plug: [port: Port] }>();
const selected = ref(false);
const image = import.meta.env.BASE_URL + 'rc505-wiring/power-strip/strip.png';
const rocker = import.meta.env.BASE_URL + 'rc505-wiring/power-strip/rocker-on.png';
const label = (port: Port) => props.zh ? '插入电源适配器 · ' + port.label : 'Connect adapter · ' + port.label;
</script>

<style scoped>
.power-strip {
  position:absolute; z-index:2; opacity:.4;
  transition:opacity 150ms ease-out;
  filter:drop-shadow(1px 3px 3px #08090abb);
}
.power-strip:is(.active,:hover,:focus-within) { opacity:1; }
img { width:100%; height:100%; pointer-events:none; }
.rocker-lit { position:absolute; left:9.30%; top:50%; width:7.5%; height:auto; transform:translate(-50%,-50%); }
button { position:absolute; border:0; background:transparent; cursor:pointer; padding:0; }
button:focus-visible { outline:2px solid #97cded; }
.socket { width:45px; height:45px; transform:translate(-50%,-50%); border-radius:50%; }
.socket:hover { box-shadow:0 0 0 1px #a5dafa99; }
.mains-switch { left:8px; top:21px; width:46px; height:42px; border-radius:5px; }
.mains-switch i { position:absolute; inset:17px auto auto 35px; width:5px; height:5px; border-radius:50%; background:#241719; }
.mains-switch::before { content:''; position:absolute; left:8px; top:7px; width:16px; height:29px; border-radius:3px; box-shadow:inset 0 7px 7px #12060375; }
.mains-switch[aria-checked="false"]::before { background:#14060377; box-shadow:inset 0 -9px 6px #0009; }
.mains-switch[aria-checked="true"] i { background:#ff7964; box-shadow:0 0 5px 2px #ff3829bd; }
</style>
