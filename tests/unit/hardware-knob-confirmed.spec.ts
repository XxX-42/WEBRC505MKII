import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import HardwareKnob from '../../src/components/ui/HardwareKnob.vue';

function dispatchPointer(type: string, values: Record<string, unknown>) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
  window.dispatchEvent(event);
}
function shown(wrapper: ReturnType<typeof mount>, value: number, angle: number) {
  expect(wrapper.attributes('aria-valuenow')).toBe(String(value));
  expect(wrapper.attributes('aria-valuetext')).toContain(String(value));
  if (wrapper.classes().includes('has-endless-visual')) {
    expect(wrapper.get('.knob-grip').attributes('data-angle')).toBe(String(angle));
  } else {
    expect(wrapper.get('.knob-cap').attributes('style')).toContain(`rotate(${angle}deg)`);
  }
}

describe('relative encoder confirmed readback', () => {
  it('does not invent readback for unhandled or rejected keyboard intents', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 50, min: 0, max: 100, step: 1, interactionMode: 'relative' } });
    await wrapper.trigger('keydown', { key: 'ArrowUp' });
    shown(wrapper, 50, 0);
    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([1]);
    await wrapper.trigger('keydown', { key: 'PageUp' });
    shown(wrapper, 50, 0);
    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([1, 10]);
    wrapper.unmount();
  });
  it('uses a capped parent readback and changes only upon a delayed acknowledgement', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 90, min: 0, max: 100, step: 1, interactionMode: 'relative' } });
    await wrapper.trigger('keydown', { key: 'PageUp' }); shown(wrapper, 90, 108);
    await wrapper.setProps({ modelValue: 95 }); shown(wrapper, 95, 121.5);
    await wrapper.trigger('keydown', { key: 'ArrowUp' }); shown(wrapper, 95, 121.5);
    await wrapper.setProps({ modelValue: 100 }); shown(wrapper, 100, 135);
    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([10, 1]);
    wrapper.unmount();
  });
  it('keeps pointer and press-rotate intents independent from acknowledged display and cancels a changed context', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 50, interactionMode: 'relative', pushable: true, interactionContextKey: 'one' } });
    await wrapper.trigger('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0, shiftKey: true });
    dispatchPointer('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: -8, shiftKey: true });
    await nextTick(); shown(wrapper, 50, 0);
    expect(wrapper.emitted('pressRotate')?.map(([delta]) => delta)).toEqual([1]);
    await wrapper.setProps({ modelValue: 75, interactionContextKey: 'two' }); shown(wrapper, 75, 67.5);
    dispatchPointer('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: -20 });
    expect(wrapper.emitted('cancel')?.[0]?.[0]).toBe('context-change');
    expect(wrapper.emitted('pressRotate')).toHaveLength(1);
    wrapper.unmount();
  });
  it('rotates an opt-in endless cap continuously while retaining confirmed bounded readback', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 100, min: 0, max: 100, interactionMode: 'relative', endlessVisual: true, pushable: true } });
    expect(wrapper.classes()).toContain('has-endless-visual');
    const grip = wrapper.get('.knob-grip');
    const top = () => grip.findAll('path').at(-1)!.attributes('d');
    const originalProfile = top();
    expect(originalProfile.split('L')).toHaveLength(30 * 4);
    await wrapper.trigger('pointerdown', { pointerId: 3, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0 });
    dispatchPointer('pointermove', { pointerId: 3, clientX: 0, clientY: -10 });
    await nextTick(); shown(wrapper, 100, 13.5);
    const turnedProfile = top();
    expect(turnedProfile).not.toBe(originalProfile);
    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([1]);
    dispatchPointer('pointermove', { pointerId: 3, clientX: 0, clientY: -11 });
    await nextTick(); shown(wrapper, 100, 15.75);
    expect(top()).not.toBe(turnedProfile);
    dispatchPointer('pointerup', { pointerId: 3 });
    await wrapper.trigger('keydown', { key: 'ArrowUp' });
    shown(wrapper, 100, 24.75);
    await wrapper.setProps({ modelValue: 20 });
    shown(wrapper, 20, 24.75);
    wrapper.unmount();
  });
  it.each(['x', 'y'])('keeps all %s drag steps while a delayed ACK updates the same target', async axis => {
    const wrapper = mount(HardwareKnob, { props: {
      modelValue: 50, interactionMode: 'relative', endlessVisual: true, pushable: true, interactionContextKey: 'input:A:bend',
    } });
    const pointer = { pointerId: 5, pointerType: 'mouse', button: 0, isPrimary: true };
    await wrapper.trigger('pointerdown', { ...pointer, clientX: 0, clientY: 0 });
    for (const distance of [4, 8, 12, 28, 52, 44]) {
      dispatchPointer('pointermove', { ...pointer, clientX: axis === 'x' ? distance : 0, clientY: axis === 'y' ? -distance : 0 });
      if (distance === 28) await wrapper.setProps({ modelValue: 51, confirmedRevision: 1 });
    }
    dispatchPointer('pointerup', pointer);
    await nextTick();
    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([1, 1, 4, 6, -2]);
    expect(wrapper.emitted('cancel')).toBeUndefined();
    expect(wrapper.emitted('release')).toHaveLength(1);
    shown(wrapper, 51, 90);
    await wrapper.setProps({ modelValue: 60, confirmedRevision: 2 });
    shown(wrapper, 60, 90);
    wrapper.unmount();
  });
  it('preserves endless rotation for press-rotate and cancels on context changes', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 50, interactionMode: 'relative', endlessVisual: true, pushable: true, interactionContextKey: 'one' } });
    await wrapper.trigger('pointerdown', { pointerId: 4, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0, shiftKey: true });
    dispatchPointer('pointermove', { pointerId: 4, clientX: 0, clientY: -8, shiftKey: true });
    await nextTick(); shown(wrapper, 50, 9);
    expect(wrapper.emitted('pressRotate')?.map(([delta]) => delta)).toEqual([1]);
    await wrapper.setProps({ interactionContextKey: 'two' });
    expect(wrapper.emitted('cancel')?.[0]?.[0]).toBe('context-change');
    dispatchPointer('pointermove', { pointerId: 4, clientX: 0, clientY: -40 });
    await nextTick(); shown(wrapper, 50, 9);
    wrapper.unmount();
  });
  it('preserves local drag preview in value mode', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 50, interactionMode: 'value' } });
    await wrapper.trigger('pointerdown', { pointerId: 2, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0 });
    dispatchPointer('pointermove', { pointerId: 2, pointerType: 'mouse', clientX: 0, clientY: -20 });
    await nextTick(); shown(wrapper, 60, 27);
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([60]);
    dispatchPointer('pointerup', { pointerId: 2, pointerType: 'mouse' }); wrapper.unmount();
  });
});
