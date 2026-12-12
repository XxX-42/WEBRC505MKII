import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick, reactive, ref } from 'vue';
import CenterMainPanel from '../../src/components/panel/CenterMainPanel.vue';
import { useDevicePanel } from '../../src/composables/useDevicePanel';
import { Transport } from '../../src/core/Transport';

const fixture = vi.hoisted(() => ({ engine: null as any, memory: null as any, rhythm: null as any, editor: null as any }));
vi.mock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => fixture.engine } }));
vi.mock('../../src/composables/useRc505Memory', () => ({ useRc505Memory: () => fixture.memory }));
vi.mock('../../src/composables/useFxPanelState', () => ({ useFxPanelState: () => ({ slots: ref([]), activeSlot: ref('A') }) }));
vi.mock('../../src/composables/useTrackFxTargetState', () => ({ useTrackFxTargetState: () => ({ activeFx: ref(null) }) }));
vi.mock('../../src/composables/useDeviceScreenEditor', () => ({ useDeviceScreenEditor: () => fixture.editor }));
vi.mock('../../src/composables/rhythmUiState', () => ({ rhythmUiState: {}, useRhythmUiControls: () => fixture.rhythm }));

const panel = useDevicePanel();
let center: VueWrapper;
const knob = (index: number) => center.findAllComponents({ name: 'HardwareKnob' })[index]!;
const turn = (delta: number, source = 'pointer') => knob(0).vm.$emit('rotate', delta, { source });
async function mixer(page: number) {
  panel.classicDispatch({ type: 'ENTER' });
  for (let i = 0; i < page; i++) panel.classicDispatch({ type: 'PAGE', direction: 1 });
  await nextTick();
}
beforeEach(() => {
  while (panel.classicState.value.returnStack.length) panel.classicDispatch({ type: 'EXIT' });
  panel.goHome();
  fixture.editor = {
    active: ref(false), fields: ref([]), selectedFieldIndex: ref(0), pageIndex: ref(0), pageCount: ref(1),
    status: ref(''), pageTitle: ref('TRACK'), selectField: (index: number) => { fixture.editor.selectedFieldIndex.value = index; },
  };
  fixture.memory = {
    state: reactive({ number: 23, name: 'Session 23', available: true, busy: false, reason: '', error: '' }),
    refresh: vi.fn(), load: vi.fn(async (slot: number) => { fixture.memory.state.number = slot; }),
  };
  fixture.rhythm = { volume: ref(60), disabled: ref(false), pending: ref(false), isPlaying: ref(false), message: ref(''),
    updateVolume: vi.fn(async () => true) };
  fixture.engine = {
    tracks: [], getMode: () => 'browser', getMixerControlIdentity: () => 'fixture-browser',
    getCapabilities: () => ({ supportsInputFx: true, supportsTrackFx: true, supportsOutputLevel: true }),
    getUiStatus: () => ({ ready: true, engineRunning: true, message: 'READY', lastError: '' }),
    getTrackHasPhrase: () => false, getOutputLevel: () => 100, getMixerState: () => ({ available: true, main: 100, tracks: [] }),
    getBrowserSharedFxSnapshot: () => [], onStatusChange: () => () => {},
  };
  Transport.getInstance().setBpm(120);
  center = mount(CenterMainPanel, {
    props: { preview: false, inputFxValue: 80, trackFxValue: 90, inputFxDisabled: false, inputFxReason: '', trackFxDisabled: false, trackFxReason: '' },
    global: { stubs: { HardwareKnob: true } },
  });
});
afterEach(() => { center.unmount(); vi.useRealTimers(); });

async function switchPage(target: 'track' | 'memory', count: number, switches: number) {
  fixture.editor.fields.value = Array.from({ length: switches }, (_, index) => ({
    key: 'switch-' + index, label: 'SW ' + index, kind: 'boolean', value: 100,
    setValue: vi.fn((n: number) => { fixture.editor.fields.value[index].value = n; }),
  }));
  fixture.editor.active.value = true;
  fixture.editor.pageCount.value = count;
  fixture.editor.pageIndex.value = count - 1;
  panel.classicDispatch({ type: 'OPEN_EDITOR', target, category: target === 'track' ? 'track' : 'play' });
  panel.classicDispatch({ type: 'EDITOR_PAGE_COUNT', count });
  for (let i = 1; i < count; i++) panel.classicDispatch({ type: 'PAGE', direction: 1 });
  await nextTick();
  return () => fixture.editor.fields.value.map((f: { value: number }) => f.value);
}

it('uses K1 alone to select and toggle the input source', async () => {
  const values = await switchPage('track', 5, 2);
  knob(1).vm.$emit('rotate', 1);
  knob(1).vm.$emit('press');
  expect(values()).toEqual([100, 100]);
  turn(1);
  knob(0).vm.$emit('press');
  expect(values()).toEqual([100, 0]);
  turn(-1);
  knob(0).vm.$emit('press');
  expect(values()).toEqual([0, 0]);
});

it('shares selection within the two ALL knob pairs without coupling their masks', async () => {
  const values = await switchPage('memory', 2, 10);
  knob(0).vm.$emit('rotate', 1);
  knob(1).vm.$emit('rotate', 1);
  knob(0).vm.$emit('press');
  knob(3).vm.$emit('rotate', 4);
  knob(2).vm.$emit('press');
  expect(values()).toEqual([100, 100, 0, 100, 100, 100, 100, 100, 100, 0]);
  knob(1).vm.$emit('press');
  knob(3).vm.$emit('press');
  expect(values()).toEqual(Array(10).fill(100));
});

it('opens the MIDI settings directly from MENU page two', async () => {
  const open = vi.fn();
  window.addEventListener('rc505-open-midi-settings', open, { once: true });
  try {
    panel.classicDispatch({ type: 'OPEN_ROOT', root: 'menu' });
    panel.classicDispatch({ type: 'PAGE', direction: 1 });
    await nextTick();
    knob(3).vm.$emit('press');
    expect(open).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener('rc505-open-midi-settings', open);
  }
});

it('previews the accumulated slot, recalls only on release and discards cancelled turns', async () => {
  turn(1); turn(5); turn(-2); await nextTick();
  expect(center.get('.play-memory-large').text()).toBe('27');
  expect(fixture.memory.load).not.toHaveBeenCalled();
  knob(0).vm.$emit('release'); await flushPromises();
  expect(fixture.memory.load).toHaveBeenCalledWith(27);
  turn(10); knob(0).vm.$emit('cancel', 'blur'); await nextTick();
  expect(center.get('.play-memory-large').text()).toBe('27');
  expect(fixture.memory.load).toHaveBeenCalledTimes(1);
});

it('coalesces keyboard repeat and cancels a pending recall on page change', async () => {
  vi.useFakeTimers();
  turn(2, 'keyboard'); turn(3, 'keyboard');
  await vi.advanceTimersByTimeAsync(110);
  expect(fixture.memory.load).toHaveBeenCalledWith(28);
  turn(3, 'keyboard'); await mixer(0);
  await vi.advanceTimersByTimeAsync(110);
  expect(fixture.memory.load).toHaveBeenCalledTimes(1);
});

it('keeps OUTPUT and mixer MASTER aligned through a delayed Web Audio render quantum', async () => {
  vi.useFakeTimers();
  let level = 100;
  fixture.engine.getOutputLevel = () => level;
  fixture.engine.setMixerLevel = vi.fn(async (_channel: string, value: number) => { window.setTimeout(() => { level = value; }, 8); });
  await mixer(4);
  knob(4).vm.$emit('update:modelValue', 127); await vi.advanceTimersByTimeAsync(1);
  expect(knob(2).props('modelValue')).toBe(127);
  knob(2).vm.$emit('rotate', 7); knob(2).vm.$emit('rotate', -2);
  await vi.advanceTimersByTimeAsync(8);
  expect(knob(4).props('modelValue')).toBe(132);
  await vi.advanceTimersByTimeAsync(12);
  expect(level).toBe(132);
  expect(knob(4).props('modelValue')).toBe(132);
  expect(fixture.engine.setMixerLevel.mock.calls).toEqual([['MASTER', 127], ['MASTER', 132]]);
});

it('retains rhythm turns while the previous volume write is pending', async () => {
  await mixer(4);
  let ack!: () => void;
  const writes: number[] = [];
  fixture.rhythm.updateVolume.mockImplementation(async () => {
    writes.push(fixture.rhythm.volume.value);
    if (writes.length === 1) await new Promise<void>(resolve => { ack = resolve; });
    return true;
  });
  turn(1); turn(8); turn(-3); await nextTick();
  expect(knob(0).props('modelValue')).toBe(66);
  expect(writes).toEqual([61]);
  ack(); await flushPromises();
  expect(writes).toEqual([61, 66]);
  expect(knob(0).props('modelValue')).toBe(66);
});

it('accumulates whole and fine tempo steps through the transport commit barrier', async () => {
  const tap = center.get('[data-panel-control="tap-tempo"]');
  await tap.trigger('keydown', { key: ' ' }); await tap.trigger('keyup', { key: ' ' });
  const release = Transport.getInstance().beginTempoCommitBarrier();
  try {
    knob(3).vm.$emit('rotate', 2);
    knob(3).vm.$emit('rotate', 4);
    knob(3).vm.$emit('pressRotate', -3);
    await nextTick();
    expect(knob(3).props('modelValue')).toBe(125.7);
  } finally { release(); }
  expect(Transport.getInstance().bpm).toBe(125.7);
});
