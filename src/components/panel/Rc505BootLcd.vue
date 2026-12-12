<template>
  <div class="boot-lcd" :style="frame === SHUTDOWN_FRAME ? { opacity: fade } : undefined"
    :data-testid="frame === SHUTDOWN_FRAME ? 'rc505-lcd-fade' : 'rc505-boot-lcd'" :data-boot-phase="phase" aria-hidden="true">
    <svg viewBox="0 0 128 64" preserveAspectRatio="none" fill="currentColor" fill-rule="evenodd"
      shape-rendering="geometricPrecision" focusable="false">
      <g v-if="frame >= 30" :opacity="ink">
        <g v-if="frame < BOOT_MODEL_FRAME" transform="translate(7 22)">
          <!-- BOSS emblem and wordmark -->
          <path d="M0 0H5V10A5.5 5.5 0 1 0 10.5 4.5H6V0H21V21H0Z
            M2.6 2V19H19V2H8V2.5H10.5A7.5 7.5 0 1 1 3 10V2Z" />
          <path d="M24 0H29V15.7H41V13H31V7H41V5H31V0H44Q46 0 46 2V9L45 10L46 11V18Q46 20 44 20H26Q24 20 24 18Z" />
          <path d="M50 0H66Q68 0 68 2V18Q68 20 66 20H50Q48 20 48 18V2Q48 0 50 0ZM53 5V15.5H63V5Z" />
          <path v-for="x in [70, 93]" :key="x" :transform="'translate(' + x + ' 0)'"
            d="M2 0H19Q21 0 21 2V6H16V5H5V7H18L21 10V18Q21 20 19 20H2Q0 20 0 18V15H5V16H16V13H2L0 11V2Q0 0 2 0Z" />
        </g>

        <g v-else>
          <!-- LOOP -->
          <path d="M38 10H42V15.7H49V17H39L38 16Z M79 10H90L91 11V15L90 16H83V17H79ZM83 12V14H87.5V12Z" />
          <path v-for="x in [51, 65]" :key="x" :transform="'translate(' + x + ' 10)'"
            d="M1 0H11Q12 0 12 1V6L11 7H1L0 6V1Q0 0 1 0ZM4 2V6H8V2Z" />
          <!-- STATION -->
          <path d="M21 19.4H32V21H23V22H31L32 23V27L31 28H20V26H28V24H21L19 23V21Z
            M34 20H46V22H42V28H38V22H34Z M46 28L51 19.4H56L61 28H57L56 27H51L50 28ZM52 24H55L54 22H53Z
            M61 20H74V22H69V28H65V22H61Z M75 19.4H79V28H75Z
            M82 20H92L93.5 21V26L92 28H82L81 26V21ZM85 22V25.5H89V22Z
            M96 19.4H101L104.5 24V19.4H109V28H102L99 23V28H96Z" />
          <!-- RC-505mkII -->
          <path d="M1 41H14L16 42V46L13 48L16 50H10L9 48H5V50H1ZM5 42V45H11V42Z
            M18 41H30V42H21V48H30V50H18L17 49V42Z M32 45H39V48H32Z
            M56 41H67L68 42V50H55V42ZM60 42V48H64V42Z" />
          <path v-for="x in [40, 70]" :key="x" :transform="'translate(' + x + ' 40)'"
            d="M0 1H13V2H5V4H12L13 5V9L12 10H0V8H9V7H0Z" />
          <path d="M86 42H94L95 43L96 42H102L103 43V50H99V44H96V50H92V44H89V50H85V43Z
            M104 41H109V45L111 42H116L113 46L117 50H111L109 47V50H104Z M117 40.4H121.5V50H117Z M123 40.4H127.5V50H123Z" />
        </g>
        <g v-if="frame >= BAR_START">
          <path d="M0 59H128V64H0ZM1 60V63H127V60Z" />
          <rect y="60" :width="barEnd" height="3" />
        </g>
      </g>
    </svg>
  </div>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue';
import { BOOT_MODEL_FRAME, BOOT_READY_FRAME, SHUTDOWN_FRAME, wiringFadeKey } from './wiringBoot';

const BAR_START = 32;
const fade = inject(wiringFadeKey)!;
const props = defineProps<{ frame: number }>();
const phase = computed(() => {
  if (props.frame === SHUTDOWN_FRAME) return 'fade';
  if (props.frame < 0) return 'off';
  if (props.frame < BAR_START) return 'backlight';
  return props.frame < BOOT_MODEL_FRAME ? 'boss' : 'model';
});

// Episode 1, 225.100 s + frame / 30. Ink first rises at 30, readable from 32.
// Measured green-channel contrast of the logo relative to the steady BOSS frame.
const ink = computed(() => [0.31, 0.31, 0.61, 0.79, 0.92, 0.92, 0.92, 0.94, 0.95, 0.96][props.frame - 30] ?? 1);

// One continuous 128-column fill across both logos, up to the right border.
const barEnd = computed(() => 3 + Math.round((props.frame - BAR_START) * (127 - 3) / (BOOT_READY_FRAME - 1 - BAR_START)));
</script>

<style scoped>
.boot-lcd {
  position: absolute;
  inset: 0;
  z-index: 13;
  box-sizing: border-box;
  padding: inherit;
  pointer-events: none;
}
.boot-lcd svg {
  display: block;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, .52);
  border-radius: 1px;
  background: #27276a;
  color: #eef0ff;
}
.boot-lcd[data-boot-phase="off"] svg,
.boot-lcd[data-boot-phase="fade"] svg { background: #000; }
</style>
