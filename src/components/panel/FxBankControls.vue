<template>
  <section class="fx-bank" :class="`fx-bank-${location}`" :aria-label="`${title} controls`"
    :aria-busy="banks.state.busy"
    :aria-description="bankSelectionDescription"
    @keydown="handleChordKey">
    <svg class="fx-bank-print" viewBox="0 0 164 182" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M0 0H36Q37 5 42 8A87 87 0 0 1 87 82H84A84 84 0 0 0 0 2Z
        M84 92H87A87 87 0 0 1 42 166Q37 170 36 174H0V172A84 84 0 0 0 84 92Z" />
      <path stroke="#ce3040" stroke-width="2" d="M0 180H164" />
    </svg>
    <div class="bank-heading">
      <span class="bank-kicker">{{ location === 'input' ? 'MIC · INST' : 'TRACK' }}</span>
      <h2>{{ title }}</h2>
    </div>

    <div class="bank-body">
      <HardwareKnob
        class="fx-bank-knob"
        appearance="classic"
        :model-value="capPosition"
        :data-fx-knob-mode="fxKnobMode"
        :data-fx-hook-waiting="hookWaiting"
        :style="hookWaiting ? { '--hook-angle': targetAngle } : undefined"
        v-bind="hookReadout"
        :confirmed-revision="knobResetRevision"
        :confirmed-only="!preview && !!knob"
        :label="knobLabel"
        :min="knob?.min ?? 0"
        :max="knob?.max ?? 100"
        :step="knob?.step ?? 1"
        :format-value="knob?.labelAt"
        :pixels-per-value-step="knob && knob.max - knob.min < 20 ? 8 : 2"
        :data-fx-target="interactionContextKey"
        :data-fx-parameter="knob?.key ?? 'amount'"
        :data-fx-target-value="knob ? knob.valueAt(displayedKnobValue) : displayedKnobValue"
        :data-fx-submitted="knob ? nativeStatus?.requestedParameters?.[knob.key] ?? browserStatus?.parameters[knob.key] : undefined"
        :data-fx-readback="confirmedKnobValue"
        :data-fx-applied-value="knob ? nativeStatus?.acknowledgedParameters?.[knob.key] ?? browserStatus?.applied?.parameters[knob.key] : undefined"
        :data-fx-applied-revision="nativeStatus?.appliedRevision ?? browserStatus?.applied?.revision"
        :data-fx-applied-frame="browserStatus?.applied?.frame"
        :data-fx-requested-revision="nativeStatus?.requestedRevision ?? browserStatus?.requestedRevision"
        :color="color"
        :size="140"
        :disabled="panelLocked || (!preview && valueDisabled)"
        :disabled-reason="valueDisabledReason"
        :interaction-context-key="gestureKey"
        :aria-label="`${title} selected effect value`"
        data-hardware-control="knob"
        @update:model-value="updateKnobValue"
      />

      <div class="bank-actions">
        <div class="fx-slot-row" role="group" :aria-label="`${title} FX slots`">
          <HardwareButton
            v-for="slot in slots"
            :key="slot.id"
            shape="circle"
            size="sm"
            class="fx-slot-button"
            appearance="classic"
            :label="slot.id"
            :color="color"
            :active="!panelLocked && !!slotStates[slot.id]?.active"
            :selected="!panelLocked && !!slotStates[slot.id]?.selected"
            :led-on="!panelLocked && !!slotStates[slot.id]?.ledOn"
            :led-color="panelLocked ? 'off' : slotStates[slot.id]?.ledColor ?? 'off'"
            :data-fx-selected="slotStates[slot.id]?.selected ? 'true' : 'false'"
            :data-fx-enabled="slotStates[slot.id]?.active ? 'true' : 'false'"
            :aria-pressed="controlLayer === 'BANK_SELECT' ? shownBank === slot.id : slotStates[slot.id]?.active ?? false"
            allow-secondary-pointer
            :disabled="!preview && slotsDisabled"
            :disabled-reason="fxUnavailableReason"
            :aria-label="controlLayer === 'BANK_SELECT' ? `${title} Bank ${slot.id}` : `${title} FX ${slot.id}${slotStates[slot.id]?.active ? ' active' : ''}`"
            :data-testid="`${location}-fx-slot-${slot.id.toLowerCase()}`"
            data-hardware-control="button"
            @press="pressSlot(slot.id)"
            @pointerdown.middle.prevent
            @auxclick.middle.prevent="editSlot(slot.id, $event)"
            @release="releaseSlot(slot.id)"
            @cancel="releaseSlot(slot.id)"
          />
        </div>

        <HardwareButton
          shape="rect"
          size="sm"
          class="fx-edit-button"
          appearance="classic"
          color="white"
          label="EDIT"
          :aria-label="`Edit ${title.toLowerCase()} effects`"
          :data-testid="`${location}-fx-edit-button`"
          data-hardware-control="button"
          allow-secondary-pointer
          :selected="!panelLocked && controlLayer !== 'NORMAL'"
          :led-on="false"
          :data-fx-layer="controlLayer"
          @press="beginEdit"
          @release="finishEdit"
          @cancel="cancelEdit"
        />
        <span class="fx-edit-hold" aria-hidden="true">(FX BANK: HOLD)</span>
      </div>
    </div>

    <p v-if="fxUnavailableReason || knobUnavailable || nativeKnobPending || knobError" class="bank-status" role="status">{{ fxUnavailableReason || valueDisabledReason }}</p>
    <p v-else class="bank-status">{{ activeFx?.id ?? 'A' }} · {{ activeFxName }} · {{ knob ? knob.labelAt(displayedKnobValue) : Math.round(displayedKnobValue) + '%' }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { createRc505FxControlState, reduceRc505FxControl, type Rc505FxControlState, type Rc505FxEvent } from '../../ui/rc505/Rc505FxControlStateMachine';
import { AudioEngine } from '../../audio/AudioEngine';
import { nativeCatalogEffectId } from '../../audio/nativeFxCatalog';
import { rc505FxKnob, usesOfficialKnob } from '../../ui/rc505/rc505FxKnob';
import { getBrowserInputFxControls, getBrowserTrackFxControls, isBrowserInputFilter } from '../../composables/browserTrackFxParameters';
import { useDevicePanel } from '../../composables/useDevicePanel';
import { useClassicPanelPreview } from '../../composables/useClassicPanelPreview';
import { createDefaultFxPresetSlots } from '../../ui/rc505/Rc505FxBankStore';
import { fxKnobMode, useRc505FxKnobPickup } from '../../composables/useRc505FxKnobMode';
import { useFxPanelState } from '../../composables/useFxPanelState';
import { useTrackFxTargetState } from '../../composables/useTrackFxTargetState';
import { useRc505Controls } from '../../composables/useRc505Controls';
import { useRc505Memory } from '../../composables/useRc505Memory';
import { useRc505FxBanks } from '../../composables/useRc505FxBanks';
import { resolveRc505FxSlot } from '../../ui/rc505/Rc505ControlStateResolver';
import { resolveNativeFxReadback } from '../../ui/rc505/Rc505FxReadback';
import { classicFxTypeLabel } from '../../ui/rc505/rc505FxTypeChoices';
import { Rc505FxSwitchController, type Rc505FxSwitchWrite } from '../../ui/rc505/Rc505FxSwitchController';
import { selectRc505FxSwitchBank, useRc505FxSwitchSettings } from '../../composables/useRc505FxSwitchSettings';
import type { FxLocation, FxSlotId } from '../../composables/usePanelFocus';
import HardwareButton from '../ui/HardwareButton.vue';
import HardwareKnob from '../ui/HardwareKnob.vue';
import { useWiringLocked } from './wiringBoot';

const panelLocked = useWiringLocked();

const props = defineProps<{ preview: boolean; location: FxLocation; title: string; color: 'red' | 'blue'; modelValue: number }>();
const emit = defineEmits<{ 'update:modelValue': [value: number]; edit: [] }>();
const sharedBank = useFxPanelState(props.location);
const controls = useRc505Controls();
const device = useDevicePanel();
const banks = useRc505FxBanks(props.location);
const engine = AudioEngine.getInstance();
const memory = useRc505Memory();
const trackTarget = useTrackFxTargetState();
const revision = ref(0);
const knobError = ref('');
const knobResetRevision = ref(0);
const poll = window.setInterval(() => revision.value++, 100);
const previewFx = useClassicPanelPreview().fx[props.location];
const slots = computed(() => props.preview ? previewFx.slots.value : sharedBank.slots.value);
const activeSlot = sharedBank.activeSlot;
const fxDisabled = sharedBank.fxDisabled;
const switchSettings = computed(() => useRc505FxSwitchSettings(engine.getMode(), props.location, banks.state.requestedBank ?? 'A'));
const switchController = new Rc505FxSwitchController();
const heldRows = new Map<FxSlotId, typeof slots.value[number]>();
const fxUnavailableReason = computed(() => switchSettings.value.state.error || banks.state.error || banks.state.unavailableReason || sharedBank.fxUnavailableReason.value);
const previewLayer = ref<Rc505FxControlState['layer']>('NORMAL');
const previewSettings = computed(() => previewFx.switches[previewFx.bank.value]
  ?? useRc505FxSwitchSettings(engine.getMode(), props.location, previewFx.bank.value).state.settings);
const previewActive = computed(() => Object.fromEntries(previewFx.slots.value.map(slot => [slot.id, slot.active])) as Record<FxSlotId, boolean>);
const previewSwitchController = new Rc505FxSwitchController();

const controlLayer = computed(() => props.preview ? previewLayer.value : controls.state.fxLayers[props.location]);
const shownBank = computed(() => props.preview
  ? previewFx.bank.value
  : banks.state.appliedBank);
watch(shownBank, (bank) => controls.setFxConfirmedBank(props.location, bank ?? null), { immediate: true, flush: 'sync' });
const bankSelectionDescription = computed(() => {
  if (controlLayer.value !== 'BANK_SELECT') return undefined;
  if (props.preview) return `Preview bank ${shownBank.value}.`;
  return `Bank selection. Requested ${banks.state.requestedBank ?? 'none'}; confirmed ${shownBank.value ?? 'none'}.`;
});

const slotsDisabled = computed(() => memory.state.busy || fxDisabled.value || !!switchSettings.value.state.error || banks.state.busy
  || (controlLayer.value === 'BANK_SELECT' && !banks.canSelect.value));
const displayedSlot = computed(() => props.preview ? previewFx.selected.value : activeSlot.value);
const activeFx = computed(() => slots.value.find((slot) => slot.id === displayedSlot.value) ?? slots.value[0]);
const activeFxName = computed(() => {
  const slot = activeFx.value;
  return slot?.type && slot.type !== 'NONE' ? classicFxTypeLabel(slot.type, slot.namedParametersByType?.[slot.type]) : '—';
});
const slotIndex = computed(() => slots.value.findIndex(slot => slot.id === displayedSlot.value));
const nativeStatus = computed(() => {
  revision.value;
  if (props.preview || engine.getMode() !== 'native' || slotIndex.value < 0) return null;
  sharedBank.runtimeStatus?.value;
  return engine.getNativeCatalogFxSlotStatus(props.location, slotIndex.value);
});
const browserStatus = computed(() => {
  revision.value;
  if (props.preview || engine.getMode() !== 'browser' || slotIndex.value < 0) return null;
  return engine.getBrowserSharedFxSnapshot?.(props.location)?.[slotIndex.value] ?? null;
});
const named = computed(() => {
  const slot = activeFx.value;
  return slot?.namedParametersByType?.[slot.type];
});
const knob = computed(() => {
  const slot = activeFx.value;
  if (!slot || !slot.type || slot.type === 'NONE') return null;
  const binding = rc505FxKnob(slot.type, named.value);
  if (!binding) return null;
  if (props.preview || usesOfficialKnob(slot)) return binding;
  // Reconnect can expose the confirmed processor before its panel row is adopted.
  const native = nativeStatus.value;
  const browser = browserStatus.value;
  if (native?.acknowledgedEffectId === nativeCatalogEffectId(slot.type) &&
      native?.acknowledgedParameters?.[binding.key] !== undefined) return binding;
  if (browser?.type === slot.type && browser.parameters[binding.key] !== undefined) return binding;
  return null;
});
const inputFilter = computed(() => props.location === 'input' && engine.getMode() === 'browser'
  && !!activeFx.value && isBrowserInputFilter(activeFx.value.type));
const knobLabel = computed(() => {
  const name = activeFxName.value;
  const parameter = knob.value?.name;
  if (parameter) return name === parameter ? name : `${name} · ${parameter}`;
  if (inputFilter.value) return `${name} · CUTOFF`;
  return activeFx.value?.type === 'FLANGER' ? 'FLANGER · LEGACY AMOUNT' : name;
});

// Only the actual destination invalidates a pointer. appliedBank can change
// A -> null -> A for every detent while the same requested bank stays mounted.
// Count synchronous A -> B -> A switches too, even before Vue renders once.
const knobEpoch = ref(0);
watch([activeFx, () => activeFx.value?.type, panelLocked, () => memory.state.busy, () => banks.state.busy,
  () => banks.state.requestedBank, () => props.preview ? previewFx.bank.value : null,
  () => named.value?.official_variant, () => knob.value?.key, fxDisabled],
  () => { knobEpoch.value++; }, { flush: 'sync' });
// The physical TRACK knob always targets the shared bank. Entering a
// private editor cancels a prior shared gesture, not the INPUT knob or the
// shared selection made by this knob's own first edit.
watch(() => props.location === 'track' && !props.preview ? trackTarget.target.value : 'shared',
  target => { if (target !== 'shared') knobEpoch.value++; }, { flush: 'sync' });
function currentKnobContext() {
  revision.value;
  return [props.location, displayedSlot.value, activeFx.value?.type, props.preview, props.preview ? previewFx.bank.value : banks.state.requestedBank,
    engine.getMode(), engine.getMixerControlIdentity(), knob.value?.key ?? 'amount', knobEpoch.value].join(':');
}
const interactionContextKey = computed(currentKnobContext);
// Switching the pickup policy cancels a gesture but cannot invalidate an ACK.
const gestureKey = computed(() => interactionContextKey.value + ':' + fxKnobMode.value);
let renderedKnobContext = gestureKey.value;
watch(gestureKey, context => { renderedKnobContext = context; }, { flush: 'post' });
const nativeReadback = computed(() => resolveNativeFxReadback(nativeStatus.value));
const nativeKnobPending = computed(() => !props.preview && !!knob.value && engine.getMode() === 'native'
  && !!sharedBank.nativeNamedParametersPending.value);

// A missing field in an official program uses the same documented default as
// the LCD only if that field hasn't already been authored. Never replace an
// existing value with a default while its processor is loading or changing.
const readbackValue = computed<number | null>(() => {
  revision.value;
  const binding = knob.value;
  const slot = activeFx.value;
  if (!binding || !slot || props.preview) return null;
  const key = binding.key;
  const native = nativeStatus.value;
  const browser = browserStatus.value;
  let value: unknown;
  if (native) {
    if (nativeReadback.value.disabled || native.acknowledgedEffectId !== nativeCatalogEffectId(slot.type)) return null;
    value = native.acknowledgedParameters?.[key];
    if (value === undefined && named.value?.[key] === undefined) {
      value = engine.getNativeCatalogFxParameterSchema?.(slot.type, props.location, 0, named.value, slotIndex.value)
        ?.parameters.find(control => control.id === key)?.defaultValue;
    }
  } else {
    if (browser?.type !== slot.type || browser.state !== 'ready') return null;
    const applied = browser.applied;
    value = applied && applied.revision === browser.requestedRevision
      ? applied.parameters[key] ?? browser.parameters[key] : browser.parameters[key];
    if (value === undefined && named.value?.[key] === undefined) {
      const controls = props.location === 'input' ? getBrowserInputFxControls(slot.type, named.value, slotIndex.value)
        : getBrowserTrackFxControls(slot.type, named.value, slotIndex.value, 'shared');
      value = inputFilter.value ? slot.value : controls.find(control => control.key === key)?.defaultValue;
    }
  }
  return typeof value === 'number' && binding.position(value) !== null ? value : null;
});
// A queued worklet update is a useful visual target, but cannot advance
// the confirmed baseline used for failure or cancellation.
const confirmedKnobValue = computed(() => {
  revision.value;
  const browser = browserStatus.value;
  const binding = knob.value;
  if (!browser || browser.requestedRevision == null || !binding) return readbackValue.value;
  if (browser.type !== activeFx.value?.type) return null;
  const applied = browser.applied?.parameters[binding.key];
  return typeof applied === 'number' && binding.position(applied) !== null ? applied : null;
});
const lastConfirmed = ref<{ context: string; value: number } | null>(null);
watch([interactionContextKey, confirmedKnobValue], ([context, value]) => {
  if (value !== null) lastConfirmed.value = { context, value };
}, { immediate: true, flush: 'sync' });
watch([() => browserStatus.value?.state, () => browserStatus.value?.applied?.revision], ([state, applied]) => {
  const confirmed = lastConfirmed.value;
  if ((state === 'error' || applied !== undefined) && knob.value && confirmed?.context === interactionContextKey.value
    && named.value?.[knob.value.key] !== confirmed.value) {
    sharedBank.restoreBrowserKnobValue(slotIndex.value, knob.value.key, confirmed.value);
  }
}, { flush: 'post' });
const nativeKnobTarget = computed(() => {
  if (!nativeKnobPending.value || !knob.value || lastConfirmed.value?.context !== interactionContextKey.value) return;
  const target = sharedBank.nativeNamedParameterTarget(slotIndex.value);
  if (target?.[knob.value.key] !== undefined) return target;
});
const knobUnavailable = computed(() => !props.preview && !!knob.value && !nativeKnobTarget.value
  && (readbackValue.value === null || nativeKnobPending.value));
const valueDisabled = computed(() => memory.state.busy || fxDisabled.value || banks.state.busy || !activeFx.value?.type
  || activeFx.value.type === 'NONE' || knobUnavailable.value);
const valueDisabledReason = computed(() => fxUnavailableReason.value || knobError.value || browserStatus.value?.error ||
  (nativeStatus.value && nativeReadback.value.disabled ? nativeReadback.value.reason :
    nativeKnobPending.value ? `Waiting for Native ${knob.value?.name} acknowledgement.` :
    knobUnavailable.value ? `${knob.value?.name} unavailable until the matching FX processor is ready.` :
    'Select an effect before editing its value.'));
const displayedKnobValue = computed(() => {
  const binding = knob.value;
  if (!binding) return props.preview ? activeFx.value?.value ?? props.modelValue : props.modelValue;
  const value = props.preview ? named.value?.[binding.key] ?? (inputFilter.value ? activeFx.value?.value : binding.defaultValue)
    : nativeKnobTarget.value?.[binding.key] ?? readbackValue.value ??
      (lastConfirmed.value?.context === interactionContextKey.value ? lastConfirmed.value.value : null);
  return value == null ? binding.min : binding.position(value) ?? binding.min;
});
const pickupEnabled = computed(() => !panelLocked.value && !!activeFx.value?.type && activeFx.value.type !== 'NONE'
  && (props.preview || !valueDisabled.value));
const { position: capPosition, waiting: hookWaiting, targetAngle, move: moveCap } =
  useRc505FxKnobPickup(displayedKnobValue, knob, pickupEnabled);
const hookReadout = computed(() => {
  if (!hookWaiting.value) return {};
  const label = (position: number) => knob.value?.labelAt(position) ?? Math.round(position) + '%';
  const hint = 'HOOK · ' + label(capPosition.value) + ' → ' + label(displayedKnobValue.value);
  return { 'aria-valuenow': displayedKnobValue.value, 'aria-valuetext': hint, title: hint };
});

// Browser snapshots are plain objects. Read again after the bank watcher has
// forwarded a knob or LCD edit, without waiting for the 100 ms status poll.
watch(() => !props.preview && engine.getMode() === 'browser' && knob.value ? named.value?.[knob.value.key] : undefined,
  () => { revision.value++; }, { flush: 'post' });

function updateKnobValue(position: number): void {
  if (!Number.isFinite(position) || panelLocked.value || renderedKnobContext !== currentKnobContext() + ':' + fxKnobMode.value) return;
  const slot = activeFx.value;
  if (!slot?.type || slot.type === 'NONE' || (!props.preview && valueDisabled.value)) return;
  if (!moveCap(position)) return;
  if (props.location === 'track' && !props.preview && trackTarget.target.value !== 'shared') trackTarget.selectTarget('shared');
  const binding = knob.value;
  if (!binding) {
    if (props.preview) slot.value = position;
    else emit('update:modelValue', position);
    return;
  }
  const value = binding.valueAt(position);
  const latest = nativeKnobTarget.value ?? named.value;
  if (!props.preview && engine.getMode() === 'native') {
    if (value === (nativeKnobTarget.value?.[binding.key] ?? readbackValue.value)) return;
    const accepted = sharedBank.setNativeNamedParameters(slotIndex.value, { ...latest, [binding.key]: value });
    knobError.value = accepted ? '' : `Native did not accept the ${binding.name} request.`;
    if (!accepted) knobResetRevision.value++;
    return;
  }
  if (latest?.[binding.key] === value) return;
  slot.namedParametersByType = { ...slot.namedParametersByType, [slot.type]: { ...latest, [binding.key]: value } };
}
watch(interactionContextKey, () => { knobError.value = ''; knobResetRevision.value++; });
const slotStates = computed(() => {
  revision.value;
  // Subscribe to Native reports as they arrive, including callback ACKs
  // between two visual timer ticks.
  if (!props.preview && engine.getMode() === 'native') sharedBank.runtimeStatus?.value;
  return Object.fromEntries(slots.value.map((slot, index) => {
    let active = false;
    if (props.preview) {
      active = slot.active;
    } else if (engine.getMode() === 'native') {
      const runtime = engine.getNativeCatalogFxSlotStatus(props.location, index);
      // The callback can still be running the old processor while a new
      // selection waits or is rejected. Its confirmed bypass drives the lamp.
      active = !!runtime?.acknowledgedEffectId && runtime.prepared === true && runtime.appliedRevision != null &&
        runtime.appliedBypassed === false && !runtime.processingFaulted && !runtime.controlFaulted;
    } else {
      const runtime = engine.getBrowserSharedFxSnapshot?.(props.location)?.[index];
      active = !!runtime?.active && runtime.state === 'ready';
    }
    const selected = controlLayer.value === 'BANK_SELECT'
      ? (props.preview ? shownBank.value : banks.state.requestedBank) === slot.id
      : displayedSlot.value === slot.id;
    const resolved = resolveRc505FxSlot({ enabled: props.preview || !slotsDisabled.value, active,
      selected, layer: controlLayer.value, appliedBank: shownBank.value === slot.id, reason: fxUnavailableReason.value });
    return [slot.id, { ...resolved, active }];
  }));
});
let interaction = createRc505FxControlState();
let editTimer: number | null = null;
function clearEditTimer() { if (editTimer !== null) window.clearTimeout(editTimer); editTimer = null; }
function dispatch(event: Rc505FxEvent): void {
  const result = reduceRc505FxControl({ ...interaction, layer: controlLayer.value }, event);
  interaction = result.state;
  if (props.preview) previewLayer.value = interaction.layer;
  else controls.setFxLayer(props.location, interaction.layer);
  for (const effect of result.effects) {
    if (props.preview) {
      if (effect.type === 'APPLY_BANK') {
        if (shownBank.value !== effect.slot) {
          applyPreviewWrites(previewSwitchController.cancel());
          previewFx.openBank(effect.slot, banks.getSavedSlots(effect.slot) ?? createDefaultFxPresetSlots());
        }
      } else if (effect.type === 'TOGGLE') {
        previewFx.selected.value = effect.slot;
        const slot = activeFx.value;
        if (slot?.type && slot.type !== 'NONE') {
          applyPreviewWrites(previewSwitchController.press(effect.slot, previewSettings.value, previewActive.value).writes);
        }
      } else {
        if (effect.slot) previewFx.selected.value = effect.slot;
        emit('edit');
      }
      continue;
    }
    if (effect.type === 'APPLY_BANK') { void banks.selectBank(effect.slot); continue; }
    if (props.location === 'track') trackTarget.selectTarget('shared');
    if (effect.type === 'OPEN_EDITOR') {
      if (effect.slot) sharedBank.selectSlot(effect.slot);
      emit('edit');
    } else {
      sharedBank.selectSlot(effect.slot);
      const slot = slots.value.find((item) => item.id === effect.slot);
      if (slot?.type && slot.type !== 'NONE') {
        const active = Object.fromEntries(slots.value.map((row, index) => {
          const runtime = engine.getMode() === 'native' ? engine.getNativeCatalogFxSlotStatus(props.location, index) : null;
          // A rapid second press reverses the in-flight intent. After a rejection
          // or host-side change, the next press starts from the applied switch.
          const busy = runtime?.editInFlight || runtime?.pendingApply || runtime?.pendingRestart || runtime?.outcomeUnknown;
          return [row.id, runtime && !busy && typeof runtime.appliedBypassed === 'boolean'
            ? !runtime.appliedBypassed : row.active];
        })) as Record<FxSlotId, boolean>;
        const result = switchController.press(effect.slot, switchSettings.value.state.settings, active);
        if (switchSettings.value.state.settings.switchModes[effect.slot] === 'MOMENT' && result.writes.some((write) => write.slot === effect.slot && write.active)) heldRows.set(effect.slot, slot);
        applySwitchWrites(result.writes);
        if (result.reason) controls.reportError('FX HOLD UNAVAILABLE', result.reason, props.location === 'input' ? 'input-fx' : 'track-fx');
      }
    }
  }
}
function beginEdit(): void {
  if ((interaction.gesture !== 'idle' && interaction.gesture !== 'tap-pending') || banks.state.busy || memory.state.busy) return;
  const quick = interaction.gesture === 'tap-pending';
  clearEditTimer();
  releaseAllSlots();
  dispatch({ type: 'EDIT_DOWN' });
  // Browser timing defaults. Roland does not document recognition thresholds.
  const holdTime = quick ? 200 : 1500;
  if (!interaction.consumed) editTimer = window.setTimeout(() => { editTimer = null; dispatch({ type: 'EDIT_HOLD' }); }, holdTime);
}
function finishEdit(): void {
  clearEditTimer();
  dispatch({ type: 'EDIT_UP', defer: props.location === 'input' && device.classicState.value.view.kind === 'play' });
  if (interaction.gesture === 'tap-pending') {
    editTimer = window.setTimeout(() => { editTimer = null; dispatch({ type: 'EDIT_TAP_TIMEOUT' }); }, 320);
  }
}
function cancelEdit(): void { clearEditTimer(); dispatch({ type: 'CANCEL' }); }
function applyPreviewWrites(writes: Rc505FxSwitchWrite[]): void {
  for (const write of writes) {
    const slot = previewFx.slots.value.find(row => row.id === write.slot);
    if (slot) slot.active = write.active;
  }
}
function applySwitchWrites(writes: Rc505FxSwitchWrite[]): void {
  for (const write of writes) {
    const index = slots.value.findIndex((slot) => slot.id === write.slot);
    const row = slots.value[index];
    if (!row) continue;
    if (row.active === write.active && engine.getMode() === 'native') {
      // A rejected switch can leave the local intent unchanged. Vue won't
      // fire its watcher again, so submit this explicit user press directly.
      engine.setFxActive(props.location, index, write.active);
    } else row.active = write.active;
  }
}
function releaseSlot(id: FxSlotId): void {
  applyPreviewWrites(previewSwitchController.release(id));
  for (const write of switchController.release(id)) {
    const original = heldRows.get(write.slot);
    if (original) original.active = false;
    heldRows.delete(write.slot);
  }
}
function releaseAllSlots(): void {
  applyPreviewWrites(previewSwitchController.cancel());
  for (const write of switchController.cancel()) {
    const original = heldRows.get(write.slot);
    if (original) original.active = false;
  }
  heldRows.clear();
}
function discardRecalledHolds(): void {
  // Memory already installed the recalled switches. A late release must not
  // submit OFF against that new graph or mutate its adopted slot rows.
  switchController.cancel(); heldRows.clear();
}
function canUseSlot(): boolean {
  return !memory.state.busy && !banks.state.busy && (props.preview || !slotsDisabled.value);
}
function pressSlot(slotId: FxSlotId): void {
  if (!canUseSlot()) return;
  dispatch({ type: 'SLOT', slot: slotId });
  if (interaction.consumed || interaction.gesture === 'idle') clearEditTimer();
}
function editSlot(slotId: FxSlotId, event: MouseEvent): void {
  if (!canUseSlot()) return;
  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  dispatch({ type: 'EDIT_SLOT', slot: slotId });
  if (interaction.gesture === 'idle') clearEditTimer();
}
function handleChordKey(event: KeyboardEvent): void {
  if ((interaction.gesture !== 'press' && interaction.gesture !== 'quick-press' && controlLayer.value !== 'BANK_SELECT') || !/^[a-d]$/i.test(event.key)) return;
  event.preventDefault();
  if (!event.repeat) pressSlot(event.key.toUpperCase() as FxSlotId);
}
watch(() => banks.state.error, (error) => {
  const scope = props.location === 'input' ? 'input-fx' : 'track-fx';
  if (error) controls.reportError('FX BANK ERROR', error, scope);
  else controls.clearError(scope);
});
watch(() => banks.state.busy, (busy) => controls.setFxBusy(props.location, busy), { immediate: true, flush: 'sync' });
watch(() => props.preview, (preview) => {
  cancelAll();
  previewLayer.value = 'NORMAL';
  if (preview) {
    previewFx.selected.value = activeSlot.value;
    previewFx.openBank(banks.state.requestedBank ?? banks.state.appliedBank ?? 'A', sharedBank.slots.value);
  }
}, { immediate: true, flush: 'sync' });
// A deferred EDIT belongs to a Play page. A refresh of the same page must
// not discard the tap, but navigating to a different screen still cancels it.
watch(() => {
  const view = device.classicState.value.view;
  return view.kind === 'play' ? view.pageIndex : null;
}, () => {
  if (interaction.gesture === 'tap-pending') cancelEdit();
});
watch(fxDisabled, (disabled) => { if (disabled) { releaseAllSlots(); cancelEdit(); } });
watch(() => memory.state.busy, (busy) => { if (busy) { releaseAllSlots(); cancelEdit(); } }, { flush: 'sync' });
watch(() => banks.state.requestedBank, releaseAllSlots, { flush: 'sync' });
watch(() => banks.state.requestedBank, (bank) => selectRc505FxSwitchBank(engine.getMode(), props.location, bank ?? 'A'), { immediate: true, flush: 'sync' });
watch(() => switchSettings.value.state.adoptionRevision, discardRecalledHolds, { flush: 'sync' });
watch(() => switchSettings.value.state.settings, releaseAllSlots, { deep: true, flush: 'sync' });
function cancelAll(): void { releaseAllSlots(); cancelEdit(); }
window.addEventListener('blur', cancelAll);
onUnmounted(() => { cancelAll(); controls.setFxBusy(props.location, false); controls.setFxConfirmedBank(props.location, null); window.clearInterval(poll); window.removeEventListener('blur', cancelAll); });
</script>

<style scoped>
.fx-bank {
  position: absolute;
  top: 0;
  bottom: 0;
  display: block;
  min-width: 0;
  min-height: 0;
  padding: 0;
  overflow: visible;
  color: #e5e7eb;
  font-family: var(--font-hardware);
}

.bank-heading { position: absolute; top: 10px; left: 16px; display: grid; gap: 3px; }
.bank-heading h2 { margin: 0; color: #e8e4eb; font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-shadow: 0 1px #07070a; }
.bank-kicker { color: #cbc4ce; font-size: 12px; letter-spacing: 0.08em; }
.bank-body { display: contents; }
.bank-actions { position: static; display: contents; width: auto; }
.fx-slot-row { display: contents; }
.bank-body :deep(.hardware-knob-wrapper.fx-bank-knob) {
  position: absolute;
  z-index: 2;
  top: 10px;
  width: 140px;
  min-height: 158px;
  gap: 7px;
  margin: 0;
}
.bank-body :deep(.fx-bank-knob .knob-stage) {
  position: relative !important;
  isolation: isolate;
  width: 140px;
  height: 140px;
  flex: 0 0 140px;
}
.bank-body :deep(.fx-bank-knob .led-ring) {
  position: absolute !important;
  inset: 0 !important;
  top: 0 !important;
  left: 0 !important;
  width: 140px !important;
  height: 140px !important;
  max-width: 140px;
  max-height: 140px;
  pointer-events: none;
}
.bank-body :deep(.fx-bank-knob .knob-cap) { z-index: 1; }
.bank-body :deep(.fx-bank-knob[data-fx-hook-waiting="true"] .knob-stage)::after {
  content: '';
  position: absolute;
  left: calc(50% - 2px);
  top: -12px;
  width: 4px;
  height: 6px;
  background: #ffcc72;
  border-radius: 1px;
  transform-origin: 2px 82px;
  transform: rotate(var(--hook-angle));
  pointer-events: none;
}
.bank-body :deep(.knob-label) { color: #e0e3e8; font-size: 12px; line-height: 1.05; }
.fx-slot-row :deep(.button-label) { font-size: 12px; }
.fx-slot-row :deep(.fx-slot-button) {
  position: absolute;
  top: 199px;
  z-index: 3;
  width: 36px !important;
  min-width: 36px !important;
  height: 36px !important;
  padding: 0 !important;
  border-radius: 50% !important;
}
.fx-slot-row :deep(.fx-slot-button:nth-of-type(1)) { left: 53px; }
.fx-slot-row :deep(.fx-slot-button:nth-of-type(2)) { left: 123px; }
.fx-slot-row :deep(.fx-slot-button:nth-of-type(3)) { left: 193px; }
.fx-slot-row :deep(.fx-slot-button:nth-of-type(4)) { left: 262px; }
.bank-actions :deep(.fx-edit-button) {
  position: absolute;
  z-index: 4;
  top: 109px;
  width: 38px !important;
  min-width: 38px !important;
  height: 38px !important;
  padding: 0 !important;
  border-radius: 50% !important;
}
.bank-actions :deep(.fx-edit-button .button-label) { font-size: 12px; }
.bank-status {
  min-height: 13px;
  margin: 0;
  color: #aeb5bf;
  font-size: 12px;
  letter-spacing: 0.08em;
  text-align: center;
  text-transform: uppercase;
}

.fx-bank-input :deep(.hardware-knob-wrapper.fx-bank-knob) { left: 70px; }
.fx-bank-track :deep(.hardware-knob-wrapper.fx-bank-knob) { left: 145px; }
.fx-bank-input .bank-actions :deep(.fx-edit-button) { left: 261px; }
.fx-bank-track .bank-actions :deep(.fx-edit-button) { top: 107px; left: 58px; }
.fx-bank-track .fx-slot-row :deep(.fx-slot-button:nth-of-type(1)) { left: 59px; }
.fx-bank-track .fx-slot-row :deep(.fx-slot-button:nth-of-type(2)) { left: 129px; }
.fx-bank-track .fx-slot-row :deep(.fx-slot-button:nth-of-type(3)) { left: 199px; }
.fx-bank-track .fx-slot-row :deep(.fx-slot-button:nth-of-type(4)) { left: 270px; }
.bank-status {
  position: absolute;
  top: 176px;
  left: 14px;
  right: 14px;
  z-index: 1;
  min-height: 14px;
  margin: 0;
  color: #aeb5bf;
  font-size: 12px;
  line-height: 1;
  letter-spacing: 0.07em;
  text-align: center;
  text-transform: uppercase;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 760px) {
  .fx-bank { padding: 0; }
}

/* The panel print stays fixed as the cap turns. Track FX mirrors Input FX. */
.fx-bank-print { position: absolute; top: -2px; width: 164px; height: 182px; color: #b8c0ce; pointer-events: none; }
.fx-bank-input .fx-bank-print { left: 140px; }
.fx-bank-track .fx-bank-print { right: 140px; transform: scaleX(-1); }

/* Keep focus styling separate from the FX and bank LEDs. */
.fx-slot-row :deep(.fx-slot-button.hardware-button:is(.is-selected, :focus-visible)) { outline: none; }
.fx-slot-row :deep(.fx-slot-button.hardware-button:focus-visible .button-label) {
  color: #fff;
}
.fx-slot-row :deep(.fx-slot-button.appearance-classic .led-ring) { inset: 3px; border-width: 4px; }
.fx-slot-row :deep(.fx-slot-button[data-led-on="false"] .led-ring) { border-color: #43444a; }
.fx-slot-row :deep(.fx-slot-button .led-ring.led-red) {
  --fx-lens: #ffbec4;
  --fx-light: #ff3651;
}
.fx-slot-row :deep(.fx-slot-button .led-ring.led-pink) {
  --fx-lens: #ffe1ff;
  --fx-light: #ef8bff;
}
.fx-slot-row :deep(.fx-slot-button .led-ring.led-blue) {
  --fx-lens: #d4ebff;
  --fx-light: #438fff;
}
.fx-slot-row :deep(.fx-slot-button[data-led-on="true"] .led-ring) {
  border-color: var(--fx-lens);
  box-shadow: 0 0 3px 1px color-mix(in srgb, var(--fx-light) 75%, transparent),
    0 0 8px color-mix(in srgb, var(--fx-light) 35%, transparent);
}

/* Passive ring and printing; edit handlers and LED-off contract are retained. */
.bank-actions :deep(.fx-edit-button) { border: 4px solid #bcc8d9; background: #23262e; box-shadow: 0 0 0 3px #090c11,inset 0 0 0 2px #0b0e14; }
.bank-actions :deep(.fx-edit-button .button-label) { position: absolute; top: -46px; border: 1px solid #c7ccd5; border-radius: 9px; padding: 0 8px; font-size: 12px; line-height: 15px; }
.bank-actions :deep(.fx-edit-button .led-dot) { display: none; }
.fx-edit-hold { position: absolute; z-index: 4; top: 87px; width: 100px; text-align: center; color: #d6dce5; font: 8px/10px Arial,sans-serif; pointer-events: none; }
.fx-bank-input .fx-edit-hold { left: 230px; }
.fx-bank-track .fx-edit-hold { top: 85px; left: 27px; }

</style>
