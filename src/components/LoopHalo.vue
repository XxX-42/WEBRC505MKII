<template>
  <div
    class="loop-halo-container"
    :class="[`appearance-${appearance}`, `mode-${effectiveMode.toLowerCase().replace('_', '-')}`]"
    :data-appearance="appearance"
    :data-indicator-mode="effectiveMode"
    :data-visual-mapping="appearance === 'classic' ? 'engineering-approximation' : 'legacy'"
    :data-indicator-pattern="classicPattern"
    :data-simulated="simulated ? 'true' : undefined"
    :data-state="currentState ?? 'unavailable'"
    :data-availability="isAvailable ? 'available' : 'unavailable'"
    role="img"
    :aria-label="computedAriaLabel"
  >
    <canvas 
      ref="canvas" 
      width="128" 
      height="128" 
      class="halo-canvas"
      :class="animationClass"
      aria-hidden="true"
    ></canvas>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { TrackState } from '../core/types';
import { AudioEngine } from '../audio/AudioEngine';

type Appearance = 'enhanced' | 'classic';
type IndicatorMode = 'STATUS' | 'LOOP_POSITION' | 'LEVEL' | 'LEGACY';
type ClassicPattern = 'off' | 'steady' | 'tempo-blink' | 'measure-position' | 'loop-position' | 'level';
type LedColor = 'off' | 'red' | 'green' | 'yellow' | 'pink' | 'blue' | 'white' | 'purple' | 'cyan';

const props = withDefaults(defineProps<{
  trackId?: number;
  appearance?: Appearance;
  indicatorMode?: Exclude<IndicatorMode, 'LEGACY'>;
  status?: TrackState | null;
  /** Enhanced-only status color. Classic uses a separate outer indicator. */
  statusColor?: LedColor | null;
  hasPhrase?: boolean;
  position?: number | null;
  readPosition?: () => number | null;
  /** Normalized level from 0 to 1; no engine level meter is inferred. */
  level?: number | null;
  readLevel?: () => number | null;
  simulated?: boolean;
  ariaLabel?: string;
}>(), {
  appearance: 'enhanced',
  indicatorMode: undefined,
  status: undefined,
  statusColor: undefined,
  hasPhrase: false,
  position: undefined,
  readPosition: undefined,
  level: undefined,
  ariaLabel: '',
});

const canvas = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let animationFrame: number | null = null;
let lastClassicFrame: string | null = null;
let lastBlinkFrame: number | null = null;
let blinkPhase = 0;
let classicHighlights: CanvasGradient[] | null = null;
let classicDiffuser: { color: string; paint: CanvasGradient } | null = null;
let classicLightLayer: CanvasRenderingContext2D | null = null;

const currentState = ref<TrackState | null>(props.status ?? null);
const currentProgress = ref<number | null>(normalize(props.position));
const sampledLevel = ref<number | null>(null);
const currentLevel = computed(() => props.readLevel ? sampledLevel.value : normalize(props.level));
const effectiveMode = computed<IndicatorMode>(() => props.indicatorMode
  ?? (props.appearance === 'classic' ? 'STATUS' : 'LEGACY'));
const RECORDING_INDICATOR_BPM = 84;
const classicPattern = computed<ClassicPattern | undefined>(() => {
  if (props.appearance !== 'classic') return undefined;
  const state = props.status === undefined ? currentState.value : props.status;
  const loopAudible = state === TrackState.PLAYING || state === TrackState.OVERDUBBING;
  if (effectiveMode.value === 'LEVEL') return loopAudible ? 'level' : 'off';
  if (effectiveMode.value === 'LOOP_POSITION') return loopAudible ? 'loop-position' : 'off';

  switch (state) {
    case TrackState.STOPPED: return props.hasPhrase ? 'steady' : 'off';
    case TrackState.RECORDING:
    case TrackState.REC_FINISHING: return 'tempo-blink';
    case TrackState.OVERDUBBING:
    case TrackState.PLAYING: return 'measure-position';
    default: return 'off';
  }
});

const isAvailable = computed(() => {
  if (classicPattern.value === 'measure-position') return currentProgress.value !== null;
  if (effectiveMode.value === 'LEVEL') return currentLevel.value !== null;
  if (effectiveMode.value === 'LOOP_POSITION') return currentProgress.value !== null;
  return currentState.value !== null;
});

function normalize(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

const computedAriaLabel = computed(() => {
  if (props.ariaLabel) return props.ariaLabel;
  const trackLabel = (props.simulated ? 'Preview: ' : '') + (props.trackId ? `Track ${props.trackId}` : 'Track');
  if (effectiveMode.value === 'LEVEL') {
    return currentLevel.value === null
      ? `${trackLabel} level unavailable`
      : `${trackLabel} level ${Math.round(currentLevel.value * 100)} percent`;
  }
  if (effectiveMode.value === 'LOOP_POSITION') {
    return currentProgress.value === null
      ? `${trackLabel} loop position unavailable`
      : `${trackLabel} loop position ${Math.round(currentProgress.value * 100)} percent`;
  }
  return `${trackLabel} status ${currentState.value ?? 'unavailable'}`;
});

const animationClass = computed(() => {
  if (props.appearance === 'classic') return '';
  if (effectiveMode.value === 'LEVEL' || effectiveMode.value === 'LOOP_POSITION') return '';
  switch (currentState.value) {
    case TrackState.RECORDING: return 'state-recording';
    case TrackState.REC_STANDBY: return 'state-rec-standby';
    case TrackState.REC_FINISHING: return 'state-rec-finishing';
    case TrackState.PLAYING: return 'state-playing';
    case TrackState.OVERDUBBING: return 'state-overdub';
    case TrackState.STOPPED: return 'state-stopped';
    default: return 'state-empty';
  }
});

const draw = (now = performance.now()) => {
  if (!ctx || !canvas.value) return;

  readTrackSignals();
  
  const w = canvas.value.width;
  const h = canvas.value.height;
  const cx = w / 2;
  const cy = h / 2;
  const r = (w / 2) - 6; // Radius
  
  if (props.appearance === 'classic') {
    drawClassicIndicator(cx, cy, now);
    animationFrame = requestAnimationFrame(draw);
    return;
  }

  lastClassicFrame = null;
  ctx.clearRect(0, 0, w, h);

  if (effectiveMode.value !== 'LEGACY') {
    drawExplicitIndicator(cx, cy, r);
    animationFrame = requestAnimationFrame(draw);
    return;
  }

  // Enhanced legacy mode intentionally preserves the existing combined ring and animations.
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#1a1a1a';
  ctx.lineWidth = 3;
  ctx.stroke();
  
  // Active Ring
  const state = currentState.value ?? TrackState.EMPTY;
  const progress = currentProgress.value ?? 0;
  if (state !== TrackState.EMPTY && state !== TrackState.STOPPED) {
    let color = '#4b5563';
    let glowIntensity = 15;
    
    if (state === TrackState.RECORDING) {
      color = '#ff0033'; // var(--led-red-recording)
      glowIntensity = 20;
    } else if (state === TrackState.REC_STANDBY) {
      // REC_STANDBY: Blinking red (waiting for measure boundary to start)
      const blinkSpeed = 500; // ms per blink cycle
      const blinkPhase = (Date.now() % blinkSpeed) / blinkSpeed;
      const blinkOpacity = 0.3 + (Math.sin(blinkPhase * Math.PI * 2) * 0.7 + 0.7) / 2;
      
      color = `rgba(255, 0, 51, ${blinkOpacity})`;
      glowIntensity = 15 * blinkOpacity;
    } else if (state === TrackState.REC_FINISHING) {
      // REC_FINISHING: Red/Green alternating blink (finishing recording at measure boundary)
      const blinkSpeed = 300; // ms per blink cycle (faster than standby)
      const blinkPhase = (Date.now() % blinkSpeed) / blinkSpeed;
      
      // Alternate between red and green
      if (blinkPhase < 0.5) {
        color = '#ff0033'; // Red
        glowIntensity = 18;
      } else {
        color = '#00ff66'; // Green
        glowIntensity = 16;
      }
    } else if (state === TrackState.PLAYING) {
      color = '#00ff66'; // var(--led-green-playing)
      glowIntensity = 18;
    } else if (state === TrackState.OVERDUBBING) {
      color = '#ffcc00'; // var(--led-yellow-overdub)
      glowIntensity = 18;
    }
    
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + (Math.PI * 2 * progress);
    
    // Draw progress arc with glow
    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, endAngle);
    ctx.strokeStyle = color;
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    
    // Multiple glow layers for intensity
    ctx.shadowBlur = glowIntensity;
    ctx.shadowColor = color;
    ctx.stroke();
    
    // Second glow layer
    ctx.shadowBlur = glowIntensity * 1.5;
    ctx.stroke();
    
    ctx.shadowBlur = 0;
  } else if (state === TrackState.STOPPED) {
    // Stopped state: dim white ring
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(240, 240, 240, 0.3)';
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  
  animationFrame = requestAnimationFrame(draw);
};

const readTrackSignals = () => {
  const trackIndex = props.trackId === undefined ? -1 : props.trackId - 1;
  const validIndex = Number.isInteger(trackIndex) && trackIndex >= 0;
  const needsStatus = effectiveMode.value === 'LEGACY' || effectiveMode.value === 'STATUS';
  const needsPosition = effectiveMode.value === 'LEGACY' || effectiveMode.value === 'LOOP_POSITION';

  if (props.status !== undefined) {
    currentState.value = props.status;
  } else if (needsStatus && validIndex) {
    const states = AudioEngine.getInstance().trackStates;
    if (!states || trackIndex >= states.length) {
      currentState.value = null;
    } else {
    const stateValues = Object.values(TrackState) as TrackState[];
      const stateIndex = Atomics.load(states, trackIndex);
    currentState.value = stateValues[stateIndex] ?? null;
    }
  } else {
    currentState.value = null;
  }

  if (props.readLevel) {
    sampledLevel.value = classicPattern.value === 'level' ? normalize(props.readLevel()) : null;
  }

  if (props.readPosition) {
    const positionVisible = classicPattern.value === 'measure-position' || classicPattern.value === 'loop-position';
    currentProgress.value = positionVisible ? normalize(props.readPosition()) : null;
  } else if (props.position !== undefined) {
    currentProgress.value = normalize(props.position);
  } else if (needsPosition && validIndex) {
    const positions = AudioEngine.getInstance().trackPositions;
    currentProgress.value = positions && trackIndex < positions.length
      ? normalize(positions[trackIndex])
      : null;
  } else {
    currentProgress.value = null;
  }
};

const drawRing = (cx: number, cy: number, radius: number, color: string, width: number) => {
  if (!ctx) return;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
};

const drawArc = (cx: number, cy: number, radius: number, fraction: number, color: string, width: number) => {
  if (!ctx || fraction <= 0) return;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fraction);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
};

const LED_PALETTE: Record<Exclude<LedColor, 'off'>, string> = {
  red: '#ff0033',
  green: '#00ff66',
  yellow: '#ffcc00',
  pink: '#ec4899',
  blue: '#3b82f6',
  white: '#f0f0f0',
  purple: '#a855f7',
  cyan: '#22d3ee',
};

// Angles measured on the front photo, clockwise from the right. The
// photographs show bright cells under a diffuser and fixed silver details.
const CLASSIC_LENS_RADIUS = 49;
const CLASSIC_LENS_START = 123;
const CLASSIC_LENS_END = 417;
const CLASSIC_EMITTER_CENTERS = [128, 148, 167, 186, 206, 226, 245, 263, 282, 300, 318, 336, 354, 372, 390, 410];
const CLASSIC_EMITTER_ENDS = CLASSIC_EMITTER_CENTERS.map((center, index) => {
  const nextCenter = CLASSIC_EMITTER_CENTERS[index + 1];
  return nextCenter === undefined ? CLASSIC_LENS_END : (center + nextCenter) / 2;
});
const CLASSIC_HIGHLIGHT_SPAN = 10;
const CLASSIC_TAIL_CELLS = 0.7;
const CLASSIC_TAIL_OPACITY = 0.8;
const CLASSIC_SILVER_DETAILS = [
  { radius: 61.8, start: 175, end: 185, width: 2.5, color: '#a7aeb9' },
  { radius: 61.8, start: 188, end: 218, width: 2.1, color: '#959da9' },
  { radius: 39, start: 353, end: 361, width: 3.6, color: '#a9b2bf' },
  { radius: 39, start: 6, end: 31, width: 3.3, color: '#909ba9' },
  { radius: 62.2, start: 261, end: 294, width: 1, color: '#535861' },
  { radius: 61.8, start: 337, end: 350, width: 1.1, color: '#5e636c' },
];

function radians(degrees: number): number {
  return degrees * Math.PI / 180;
}

function strokeClassicArc(
  context: CanvasRenderingContext2D, cx: number, cy: number, radius: number,
  start: number, end: number, width: number, paint: string | CanvasGradient,
) {
  context.beginPath();
  context.arc(cx, cy, radius, radians(start), radians(end));
  context.lineWidth = width;
  context.strokeStyle = paint;
  context.stroke();
}

function tintWithWhite(color: string, amount: number): string {
  const value = Number.parseInt(color.slice(1), 16);
  const channels = [value >> 16, (value >> 8) & 255, value & 255];
  return `rgb(${channels.map(channel => Math.round(channel + (255 - channel) * amount)).join(', ')})`;
}

function getClassicIllumination(now: number): number {
  const pattern = classicPattern.value;
  if (pattern === 'tempo-blink') {
    const elapsed = Math.max(0, now - (lastBlinkFrame ?? now));
    lastBlinkFrame = now;
    blinkPhase = (blinkPhase + elapsed * RECORDING_INDICATOR_BPM / 60_000) % 1;
    if (blinkPhase >= 0.5) return 0;
  } else {
    lastBlinkFrame = null;
    blinkPhase = 0;
  }
  switch (pattern) {
    case 'steady':
    case 'tempo-blink': return 1;
    case 'measure-position':
    case 'loop-position': return currentProgress.value ?? 0;
    case 'level': return currentLevel.value ?? 0;
    default: return 0;
  }
}

const drawClassicIndicator = (cx: number, cy: number, now: number) => {
  if (!ctx) return;
  // The official photo shows red outside the green PLAY key. The guide
  // describes outer motion, without publishing an outer color table.
  const color = effectiveMode.value === 'STATUS' ? '#ff0033' : '#aeb6c2';
  // The playback cursor and meter advance by whole emitters. The diffuser
  // joins adjacent lit emitters without introducing dark seams between them.
  const litCount = Math.ceil(getClassicIllumination(now) * CLASSIC_EMITTER_CENTERS.length);
  const end = CLASSIC_EMITTER_ENDS[litCount - 1] ?? CLASSIC_LENS_START;
  const fades = classicPattern.value === 'measure-position'
    || classicPattern.value === 'loop-position' || classicPattern.value === 'level';
  const frame = `${color}:${litCount}:${fades}`;
  if (frame === lastClassicFrame) return;
  lastClassicFrame = frame;

  ctx.clearRect(0, 0, cx * 2, cy * 2);
  ctx.lineCap = 'butt';
  strokeClassicArc(ctx, cx, cy, CLASSIC_LENS_RADIUS, CLASSIC_LENS_START, CLASSIC_LENS_END, 10, '#292b32');
  for (const detail of CLASSIC_SILVER_DETAILS) {
    strokeClassicArc(ctx, cx, cy, detail.radius, detail.start, detail.end, detail.width, detail.color);
  }
  if (end <= CLASSIC_LENS_START) return;

  // The arc is a single lit diffuser. Soft highlights fade into its color.
  if (!classicLightLayer) {
    const layer = document.createElement('canvas');
    layer.width = cx * 2;
    layer.height = cy * 2;
    classicLightLayer = layer.getContext('2d');
  }
  const context = classicLightLayer;
  if (!context) return;
  context.clearRect(0, 0, cx * 2, cy * 2);
  if (classicDiffuser?.color !== color) {
    const halfWidth = 5.5;
    const paint = context.createRadialGradient(cx, cy, CLASSIC_LENS_RADIUS - halfWidth, cx, cy, CLASSIC_LENS_RADIUS + halfWidth);
    const centerColor = tintWithWhite(color, 0.16);
    paint.addColorStop(0, color + '00');
    paint.addColorStop(0.16, color + '76');
    paint.addColorStop(0.32, centerColor);
    paint.addColorStop(0.68, centerColor);
    paint.addColorStop(0.84, color + '76');
    paint.addColorStop(1, color + '00');
    classicDiffuser = { color, paint };
  }
  strokeClassicArc(context, cx, cy, CLASSIC_LENS_RADIUS, CLASSIC_LENS_START, end, 11, classicDiffuser.paint);

  classicHighlights ??= CLASSIC_EMITTER_CENTERS.map(center => {
    const x = cx + Math.cos(radians(center)) * CLASSIC_LENS_RADIUS;
    const y = cy + Math.sin(radians(center)) * CLASSIC_LENS_RADIUS;
    const glow = context.createRadialGradient(x, y, 0, x, y, 7.3);
    glow.addColorStop(0, 'rgba(255, 255, 255, 0.52)');
    glow.addColorStop(0.42, 'rgba(255, 255, 255, 0.23)');
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    return glow;
  });

  for (let index = 0; index < litCount; index += 1) {
    const center = CLASSIC_EMITTER_CENTERS[index]!;
    const start = Math.max(CLASSIC_LENS_START, center - CLASSIC_HIGHLIGHT_SPAN);
    const stop = Math.min(center + CLASSIC_HIGHLIGHT_SPAN, end);
    strokeClassicArc(context, cx, cy, CLASSIC_LENS_RADIUS, start, stop, 8, classicHighlights[index]!);
  }
  if (fades && typeof context.createConicGradient === 'function') {
    const span = end - CLASSIC_LENS_START;
    const lastCellStart = CLASSIC_EMITTER_ENDS[litCount - 2] ?? CLASSIC_LENS_START;
    const tail = (end - lastCellStart) * CLASSIC_TAIL_CELLS;
    const mask = context.createConicGradient(radians(CLASSIC_LENS_START), cx, cy);
    mask.addColorStop(0, '#fff');
    mask.addColorStop((span - tail) / 360, '#fff');
    // Blend into the dimmer tail without a visible step at its leading edge.
    mask.addColorStop((span - tail * 0.9) / 360, `rgb(255 255 255 / ${CLASSIC_TAIL_OPACITY})`);
    mask.addColorStop((span - tail * 0.45) / 360, `rgb(255 255 255 / ${CLASSIC_TAIL_OPACITY / 2})`);
    mask.addColorStop(span / 360, '#ffffff00');
    mask.addColorStop(1, '#ffffff00');
    context.save();
    context.globalCompositeOperation = 'destination-in';
    context.fillStyle = mask;
    context.fillRect(0, 0, cx * 2, cy * 2);
    context.restore();
  }
  ctx.drawImage(context.canvas, 0, 0);
};

const drawExplicitIndicator = (cx: number, cy: number, radius: number) => {
  if (!ctx) return;
  drawRing(cx, cy, radius, '#1a1a1a', 3);

  if (effectiveMode.value === 'STATUS') {
    // Status meaning is resolved by the shared control resolver. Unknown/off
    // remains dark; this component only maps the resolved color to app RGB.
    const statusColor = props.statusColor && props.statusColor !== 'off'
      ? LED_PALETTE[props.statusColor]
      : null;
    if (statusColor) drawRing(cx, cy, radius, statusColor, 4);
    return;
  }

  if (effectiveMode.value === 'LOOP_POSITION') {
    if (currentProgress.value !== null) {
      drawArc(cx, cy, radius, currentProgress.value, '#aeb6c2', 5);
    }
    return;
  }

  if (effectiveMode.value === 'LEVEL' && currentLevel.value !== null) {
    drawArc(cx, cy, radius, currentLevel.value, '#aeb6c2', 5);
  }
};

onMounted(() => {
  if (canvas.value) {
    ctx = canvas.value.getContext('2d');
    draw();
  }
});

onUnmounted(() => {
  if (animationFrame !== null) cancelAnimationFrame(animationFrame);
});
</script>

<style scoped>
.loop-halo-container {
  position: relative;
  width: 128px;
  height: 128px;
  display: flex;
  align-items: center;
  justify-content: center;
  
  /* CRITICAL: Circular clipping to prevent rotating square from showing */
  border-radius: 50%;
  overflow: hidden;
}

.halo-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  
  /* CRITICAL: Ensure circular canvas and transparent background */
  border-radius: 50%;
  background: transparent;
}

/* ========================================
   ADVANCED LED ANIMATIONS
   ======================================== */

/* RECORDING: Fast Pulse (Heartbeat) */
@keyframes recording-pulse {
  0%, 100% {
    filter: brightness(1) drop-shadow(0 0 8px rgba(255, 0, 51, 0.8));
  }
  50% {
    filter: brightness(1.4) drop-shadow(0 0 20px rgba(255, 0, 51, 1));
  }
}

.state-recording {
  animation: recording-pulse 0.8s ease-in-out infinite;
}

/* REC_STANDBY: Fast Blink (Waiting for Measure) */
@keyframes rec-standby-blink {
  0%, 100% {
    opacity: 0.3;
    filter: brightness(0.6) drop-shadow(0 0 4px rgba(255, 0, 51, 0.4));
  }
  50% {
    opacity: 1;
    filter: brightness(1.2) drop-shadow(0 0 16px rgba(255, 0, 51, 0.9));
  }
}

.state-rec-standby {
  animation: rec-standby-blink 0.5s ease-in-out infinite;
}

/* REC_FINISHING: Red/Green Alternating (Finishing at Measure) */
@keyframes rec-finishing-alternate {
  0%, 49% {
    filter: brightness(1.2) drop-shadow(0 0 12px rgba(255, 0, 51, 0.9));
  }
  50%, 100% {
    filter: brightness(1.2) drop-shadow(0 0 12px rgba(0, 255, 102, 0.9));
  }
}

.state-rec-finishing {
  animation: rec-finishing-alternate 0.3s step-end infinite;
}

/* PLAYING: Smooth Rotation */
@keyframes playing-rotate {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.state-playing {
  /* Removed rotation to keep start angle fixed at 12 o'clock */
  filter: drop-shadow(0 0 8px rgba(0, 255, 102, 0.6));
}

/* OVERDUBBING: Slow Blink */
@keyframes overdub-blink {
  0%, 100% {
    opacity: 1;
    filter: brightness(1) drop-shadow(0 0 10px rgba(255, 204, 0, 0.8));
  }
  50% {
    opacity: 0.5;
    filter: brightness(0.7) drop-shadow(0 0 4px rgba(255, 204, 0, 0.4));
  }
}

.state-overdub {
  animation: overdub-blink 1.5s ease-in-out infinite;
}

/* STOPPED: Gentle Breathing */
@keyframes stopped-breathe {
  0%, 100% {
    opacity: 0.6;
  }
  50% {
    opacity: 0.3;
  }
}

.state-stopped {
  animation: stopped-breathe 3s ease-in-out infinite;
}

/* EMPTY: No animation, very dim */
.state-empty {
  opacity: 0.3;
}
</style>
