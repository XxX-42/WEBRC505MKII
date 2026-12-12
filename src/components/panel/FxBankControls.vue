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
        :model-value="displayedKnobValue"
        :confirmed-revision="knobResetRevision"
        :confirmed-only="!preview && activeFx?.type === 'FLANGER' && !legacyFlanger"
        :label="inputFilterCutoff !== null ? `${activeFxName} · CUTOFF` : activeFx?.type === 'FLANGER' && preview ? 'FLANGER · E.LEVEL' : legacyFlanger ? 'FLANGER · LEGACY AMOUNT' : activeFxName"
        :color="color"
        :size="140"
        :disabled="panelLocked || (!preview && valueDisabled)"
        :disabled-reason="valueDisabledReason"
        :interaction-context-key="interactionContextKey"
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

    <p v-if="fxUnavailableReason || flangerKnobUnavailable || nativeKnobPending || knobError" class="bank-status" role="status">{{ fxUnavailableReason || valueDisabledReason }}</p>
    <p v-else class="bank-status">{{ activeFx?.id ?? 'A' }} · {{ activeFxName }} · {{ Math.round(displayedKnobValue) }}%</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { createRc505FxControlState, reduceRc505FxControl, type Rc505FxControlState, type Rc505FxEvent } from '../../ui/rc505/Rc505FxControlStateMachine';
import { AudioEngine } from '../../audio/AudioEngine';
import { getBrowserTrackFxControls, isBrowserInputFilter } from '../../composables/browserTrackFxParameters';
import { useDevicePanel } from '../../composables/useDevicePanel';
import { useClassicPanelPreview } from '../../composables/useClassicPanelPreview';
import { createDefaultFxPresetSlots } from '../../ui/rc505/Rc505FxBankStore';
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
// The official FLANGER knob is E.LEVEL. The legacy amount route also edits
// depth, while entering official mode currently applies additional defaults.
// Do not silently change either depth or other controls until an isolated
// official-parameter transition is available.
// Browser processors expose plain snapshots. Re-read after the bank watcher
// applies an edit from either the LCD or this knob, before the next paint.
watch(() => !props.preview && engine.getMode() === 'browser' && activeFx.value?.type === 'FLANGER'
  ? activeFx.value.namedParametersByType?.FLANGER?.official_e_level : undefined,
  () => { revision.value++; }, { flush: 'post' });
const flangerKnobValue = computed<number | null>(() => {
  revision.value;
  if (props.preview || activeFx.value?.type !== 'FLANGER') return null;
  const index = slots.value.findIndex(slot => slot.id === activeSlot.value);
  if (index < 0) return null;
  if (engine.getMode() === 'native') {
    sharedBank.runtimeStatus?.value;
    const runtime = engine.getNativeCatalogFxSlotStatus(props.location, index);
    if (resolveNativeFxReadback(runtime).disabled || runtime?.acknowledgedEffectId !== 'flanger') return null;
    const value = runtime.acknowledgedParameters?.official_e_level;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
  const runtime = engine.getBrowserSharedFxSnapshot(props.location)?.[index];
  const value = runtime?.parameters?.official_e_level;
  return runtime?.type === 'FLANGER' && runtime.state === 'ready' && typeof value === 'number' && Number.isFinite(value) ? value : null;
});
const nativeFlangerTarget = computed(() => {
  if (props.preview || !nativeKnobPending.value || lastConfirmed.value?.context !== interactionContextKey.value) return;
  const index = slots.value.findIndex(slot => slot.id === activeSlot.value);
  const target = sharedBank.nativeNamedParameterTarget(index);
  if (target?.official_e_level !== undefined) return target;
});
const legacyFlanger = computed(() => activeFx.value?.type === 'FLANGER' && !nativeFlangerTarget.value
  && flangerKnobValue.value === null
  && !Object.keys(activeFx.value.namedParametersByType?.FLANGER ?? {}).some(key => key.startsWith('official_')));
const flangerKnobUnavailable = computed(() => activeFx.value?.type === 'FLANGER' && !legacyFlanger.value && flangerKnobValue.value === null);
const nativeKnobPending = computed(() => activeFx.value?.type === 'FLANGER' && engine.getMode() === 'native' && !!sharedBank.nativeNamedParametersPending.value);
const valueDisabled = computed(() => memory.state.busy || fxDisabled.value || banks.state.busy || !activeFx.value?.type || activeFx.value.type === 'NONE' ||
  (!nativeFlangerTarget.value && (flangerKnobUnavailable.value || nativeKnobPending.value)));
const nativeKnobReadbackReason = computed(() => {
  if (activeFx.value?.type !== 'FLANGER' || engine.getMode() !== 'native') return '';
  const index = slots.value.findIndex(slot => slot.id === activeSlot.value);
  sharedBank.runtimeStatus?.value;
  const readback = resolveNativeFxReadback(index < 0 ? null : engine.getNativeCatalogFxSlotStatus(props.location, index));
  return readback.disabled ? readback.reason : '';
});
const valueDisabledReason = computed(() => fxUnavailableReason.value || knobError.value || (nativeKnobPending.value ? 'Waiting for Native E.LEVEL acknowledgement.' : nativeKnobReadbackReason.value || (flangerKnobUnavailable.value
  ? 'E.LEVEL unavailable until official FLANGER parameters are applied; legacy mix preserved.'
  : 'Select an effect before editing its value.')));
// Even a same-slot Memory recall replaces the row. Keep an epoch so a rapid
// A -> B -> A switch within one Vue flush still cancels the first gesture.
const knobEpoch = ref(0);
watch([activeFx, () => activeFx.value?.type, panelLocked, () => memory.state.busy, () => banks.state.busy,
  () => banks.state.requestedBank, shownBank, () => activeFx.value?.namedParametersByType?.[activeFx.value.type]?.official_variant],
  () => { knobEpoch.value++; }, { flush: 'sync' });
function currentKnobContext() {
  revision.value;
  return [props.location, displayedSlot.value, activeFx.value?.type, props.preview, shownBank.value, banks.state.requestedBank,
    banks.state.appliedBank, engine.getMode(), engine.getMixerControlIdentity(), trackTarget.target.value, knobEpoch.value].join(':');
}
const interactionContextKey = computed(currentKnobContext);
// Window pointer events can arrive before Vue propagates the new key.
let renderedKnobContext = interactionContextKey.value;
watch(interactionContextKey, context => { renderedKnobContext = context; }, { flush: 'post' });
const lastConfirmed = ref<{ context: string; value: number } | null>(null);
watch([interactionContextKey, flangerKnobValue], ([context, value]) => {
  if (value !== null) lastConfirmed.value = { context, value };
}, { immediate: true, flush: 'sync' });
const flangerPreviewDefault = computed(() => getBrowserTrackFxControls('FLANGER', activeFx.value?.namedParametersByType?.FLANGER)
  .find(control => control.key === 'official_e_level')?.defaultValue ?? activeFx.value?.value ?? 0);
const inputFilterCutoff = computed(() => {
  const slot = activeFx.value;
  if (props.location !== 'input' || engine.getMode() !== 'browser' || !slot || !isBrowserInputFilter(slot.type)) return null;
  return slot.namedParametersByType?.[slot.type]?.official_cutoff ?? slot.value;
});
const displayedKnobValue = computed(() => {
  if (inputFilterCutoff.value !== null) return inputFilterCutoff.value;
  if (props.preview) return activeFx.value?.type === 'FLANGER'
    ? activeFx.value.namedParametersByType?.FLANGER?.official_e_level ?? flangerPreviewDefault.value
    : activeFx.value?.value ?? props.modelValue;
  return nativeFlangerTarget.value?.official_e_level ?? flangerKnobValue.value
    ?? (lastConfirmed.value?.context === interactionContextKey.value ? lastConfirmed.value.value : props.modelValue);
});
function updateKnobValue(value: number): void {
  if (!Number.isFinite(value) || panelLocked.value || renderedKnobContext !== currentKnobContext()) return;
  if (inputFilterCutoff.value !== null) {
    const slot = activeFx.value;
    if (!slot || (!props.preview && valueDisabled.value)) return;
    const named = slot.namedParametersByType?.[slot.type];
    if (named?.official_cutoff !== undefined) {
      slot.namedParametersByType = { ...slot.namedParametersByType,
        [slot.type]: { ...named, official_cutoff: Math.round(value) } };
    } else if (props.preview) {
      slot.value = value;
    } else {
      emit('update:modelValue', value);
    }
    return;
  }
  if (props.preview) {
    const slot = activeFx.value;
    if (!slot?.type || slot.type === 'NONE') return;
    if (slot.type === 'FLANGER') {
      slot.namedParametersByType = { ...slot.namedParametersByType,
        FLANGER: { ...slot.namedParametersByType?.FLANGER, official_e_level: Math.round(value) } };
    } else slot.value = value;
    return;
  }
  if (valueDisabled.value) return;
  if (activeFx.value?.type !== 'FLANGER' || legacyFlanger.value) { emit('update:modelValue', value); return; }
  if (flangerKnobValue.value === null && !nativeFlangerTarget.value) return;
  const index = slots.value.findIndex(slot => slot.id === activeSlot.value);
  if (index < 0) return;
  const bounded = Math.max(0, Math.min(100, Math.round(value)));
  const slot = activeFx.value;
  const pending = nativeFlangerTarget.value;
  if (engine.getMode() === 'native' && bounded === (pending?.official_e_level ?? flangerKnobValue.value)) return;
  const named = { ...slot.namedParametersByType?.FLANGER, ...pending, official_e_level: bounded };
  if (engine.getMode() === 'native') {
    const accepted = sharedBank.setNativeNamedParameters(index, named);
    knobError.value = accepted ? '' : 'Native did not accept the E.LEVEL request.';
    if (!accepted) knobResetRevision.value++;
  } else {
    slot.namedParametersByType = { ...slot.namedParametersByType, FLANGER: named };
  }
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
    return [slot.id, { ...resolved, active: !props.preview && engine.getMode() === 'native' ? active : slot.active }];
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
watch(() => device.classicState.value.view, () => {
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
