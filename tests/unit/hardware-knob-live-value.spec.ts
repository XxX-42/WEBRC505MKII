import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import HardwareKnob from '../../src/components/ui/HardwareKnob.vue';

const pointer = { pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0 };
async function send(type: string, clientY = 0) {
  window.dispatchEvent(Object.assign(new Event(type), { pointerId: pointer.pointerId, clientY }));
  await nextTick();
}

function knob() {
  const wrapper = mount(HardwareKnob, { props: {
    modelValue: 50, confirmedOnly: true, step: 1, interactionContextKey: 'a',
  } });
  const cap = wrapper.get('.knob-cap');
  return {
    wrapper,
    angle: () => (cap.element as HTMLElement).style.transform,
    ring: () => wrapper.get('.value-arc').attributes('stroke-dasharray'),
    values: () => wrapper.emitted('update:modelValue')?.map(([value]) => value),
  };
}

describe('value knob feedback while awaiting readback', () => {
  it('keeps the cap and ring on the latest input through delayed readback and pointerup', async () => {
    const { wrapper, angle, ring, values } = knob();
    const initial = ring();
    await wrapper.trigger('pointerdown', pointer);
    await send('pointermove', -10);
    await send('pointermove', -20);
    expect(angle()).toBe('rotate(27deg)');
    expect(ring()).not.toBe(initial);
    expect(wrapper.attributes('aria-valuenow')).toBe('50');
    await wrapper.setProps({ modelValue: 55, confirmedRevision: 1 });
    expect(angle()).toBe('rotate(27deg)');
    await send('pointermove', -40);
    await send('pointerup');
    expect(angle()).toBe('rotate(54deg)');
    expect(values()).toEqual([55, 60, 70]);
    expect(wrapper.attributes('aria-valuenow')).toBe('55');
    await wrapper.setProps({ modelValue: 70, confirmedRevision: 2 });
    expect(wrapper.attributes('aria-valuenow')).toBe('70');
    expect(angle()).toBe('rotate(54deg)');
    wrapper.unmount();
  });

  it('accumulates repeated keys and reconciles a rejection with unchanged readback', async () => {
    const { wrapper, angle, values } = knob();
    await wrapper.trigger('keydown', { key: 'PageUp' });
    await wrapper.trigger('keydown', { key: 'PageUp' });
    expect(values()).toEqual([60, 70]);
    expect(angle()).toBe('rotate(54deg)');
    expect(wrapper.attributes('aria-valuenow')).toBe('50');
    await wrapper.setProps({ confirmedRevision: 1 });
    expect(angle()).toBe('rotate(0deg)');
    wrapper.unmount();
  });

  it('reconciles a rejected drag on release and rolls back a cancelled gesture', async () => {
    const { wrapper, angle } = knob();
    await wrapper.trigger('pointerdown', pointer);
    await send('pointermove', -20);
    await wrapper.setProps({ confirmedRevision: 1 });
    expect(angle()).toBe('rotate(27deg)');
    await send('pointerup');
    expect(angle()).toBe('rotate(0deg)');
    await wrapper.trigger('pointerdown', pointer);
    await send('pointermove', -40);
    await send('pointercancel');
    expect(angle()).toBe('rotate(0deg)');
    wrapper.unmount();
  });

  it('responds immediately when reversing at the limit, without duplicate writes', async () => {
    const { wrapper, values } = knob();
    await wrapper.trigger('pointerdown', pointer);
    await send('pointermove', -200);
    await send('pointermove', -220);
    await send('pointermove', -218);
    expect(values()).toEqual([100, 99]);
    wrapper.unmount();
  });

  it('drops the prior target when switching contexts even with identical readback', async () => {
    const { wrapper, angle, values } = knob();
    await wrapper.trigger('pointerdown', pointer);
    await send('pointermove', -40);
    await wrapper.setProps({ interactionContextKey: 'b' });
    await send('pointermove', -80);
    expect(angle()).toBe('rotate(0deg)');
    await wrapper.trigger('keydown', { key: 'ArrowUp' });
    expect(values()).toEqual([70, 51]);
    wrapper.unmount();
  });
});
