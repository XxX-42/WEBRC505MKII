import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import HardwareButton from '../../src/components/ui/HardwareButton.vue';
import HardwareKnob from '../../src/components/ui/HardwareKnob.vue';
import HardwareFader from '../../src/components/ui/HardwareFader.vue';
import { createRc505FxControlState, reduceRc505FxControl } from '../../src/ui/rc505/Rc505FxControlStateMachine';
import LoopHalo from '../../src/components/LoopHalo.vue';

const pointerEvent = (type: string, init: Record<string, unknown> = {}) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(init)) {
    Object.defineProperty(event, key, { configurable: true, value });
  }
  return event;
};

const dispatchPointer = (target: EventTarget, type: string, init: Record<string, unknown> = {}) => {
  target.dispatchEvent(pointerEvent(type, init));
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('confirmed-only mixer display', () => {
  it('keeps the fader at confirmed value when a failed write reads back the same value', async () => {
    const wrapper = mount(HardwareFader, { props: { modelValue: 100, max: 200, confirmedOnly: true } });
    await wrapper.get('input').setValue('150');
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([150]);
    expect(wrapper.get('.fader-value').text()).toBe('100');
    await wrapper.setProps({ modelValue: 100 });
    expect(wrapper.get('.fader-value').text()).toBe('100'); wrapper.unmount();
  });
  it('resets keyboard intent after reconciliation even when confirmed value is unchanged', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 100, max: 200, step: 1, confirmedOnly: true, confirmedRevision: 0 } });
    await wrapper.trigger('keydown', { key: 'ArrowUp' });
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([101]);
    expect(wrapper.attributes('aria-valuenow')).toBe('100');
    await wrapper.setProps({ confirmedRevision: 1 });
    await wrapper.trigger('keydown', { key: 'ArrowUp' });
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual([101]); wrapper.unmount();
  });
});

describe('HardwareButton interaction semantics', () => {
  it('emits one press and one release for a pointer activation despite the follow-up click', async () => {
    const wrapper = mount(HardwareButton, { props: { label: 'PLAY' } });

    await wrapper.trigger('pointerdown', { pointerId: 7, button: 0, isPrimary: true });
    await wrapper.trigger('pointerup', { pointerId: 7, button: 0 });
    // Compatibility clicks can arrive in a later task, after a zero-ms timer.
    await new Promise((resolve) => setTimeout(resolve, 10));
    wrapper.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));

    expect(wrapper.emitted('press')).toHaveLength(1);
    expect(wrapper.emitted('release')).toHaveLength(1);
    expect(wrapper.emitted('cancel')).toBeUndefined();
    wrapper.unmount();
  });

  it('uses the same press/release events for keyboard and ignores repeat keydown', async () => {
    const wrapper = mount(HardwareButton, { props: { label: 'PLAY' } });

    await wrapper.trigger('keydown', { key: ' ', repeat: false });
    await wrapper.trigger('keydown', { key: ' ', repeat: true });
    await wrapper.trigger('keyup', { key: ' ' });
    await wrapper.trigger('click');

    expect(wrapper.emitted('press')).toHaveLength(1);
    expect(wrapper.emitted('release')).toHaveLength(1);
    wrapper.unmount();
  });

  it('reports pointer cancellation without completing a normal release', async () => {
    const wrapper = mount(HardwareButton, { props: { label: 'STOP' } });

    await wrapper.trigger('pointerdown', { pointerId: 4, button: 0, isPrimary: true });
    await wrapper.trigger('pointercancel', { pointerId: 4 });

    expect(wrapper.emitted('press')).toHaveLength(1);
    expect(wrapper.emitted('release')).toBeUndefined();
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    wrapper.unmount();
  });

  it('allows a second touch to complete an EDIT and A chord once', async () => {
    let state = createRc505FxControlState(); const effects: string[] = [];
    const dispatch = (event: Parameters<typeof reduceRc505FxControl>[1]) => {
      const result = reduceRc505FxControl(state, event); state = result.state;
      effects.push(...result.effects.map(effect => effect.type));
    };
    const edit = mount(HardwareButton, { props: { allowSecondaryPointer: true }, attrs: { onPress: () => dispatch({ type: 'EDIT_DOWN' }), onRelease: () => dispatch({ type: 'EDIT_UP' }), onCancel: () => dispatch({ type: 'CANCEL' }) } });
    const slot = mount(HardwareButton, { props: { allowSecondaryPointer: true }, attrs: { onPress: () => dispatch({ type: 'SLOT', slot: 'A' }) } });
    await edit.trigger('pointerdown', { pointerId: 1, button: 0, isPrimary: true, pointerType: 'touch' });
    await slot.trigger('pointerdown', { pointerId: 2, button: 0, isPrimary: false, pointerType: 'touch' });
    await slot.trigger('pointerup', { pointerId: 2, button: 0 });
    await edit.trigger('pointerup', { pointerId: 1, button: 0 });
    expect(effects).toEqual(['OPEN_EDITOR']); edit.unmount(); slot.unmount();
  });

  it('keeps a disabled hardware button inert', async () => {
    const wrapper = mount(HardwareButton, { props: { disabled: true, disabledReason: 'Unavailable' } });

    await wrapper.trigger('pointerdown', { pointerId: 1, button: 0, isPrimary: true });
    await wrapper.trigger('keydown', { key: 'Enter' });

    expect(wrapper.attributes('disabled')).toBeDefined();
    expect(wrapper.attributes('title')).toBe('Unavailable');
    expect(wrapper.emitted('press')).toBeUndefined();
    wrapper.unmount();
  });

  it('keeps the Classic LED independent from held and logical active state', async () => {
    const wrapper = mount(HardwareButton, {
      props: { appearance: 'classic', active: true, color: 'red', label: 'TRACK' },
    });

    await wrapper.trigger('pointerdown', { pointerId: 12, button: 0, isPrimary: true, pointerType: 'mouse' });

    expect(wrapper.classes()).toContain('is-active');
    expect(wrapper.classes()).toContain('is-pressed');
    expect(wrapper.classes()).not.toContain('active');
    expect(wrapper.get('.led-ring').classes()).toContain('led-off');
    expect(wrapper.get('.led-ring').classes()).not.toContain('led-red');
    wrapper.unmount();
  });

  it('uses the explicit localized LED color while Classic remains mechanically pressed', async () => {
    const wrapper = mount(HardwareButton, {
      props: {
        appearance: 'classic',
        color: 'red',
        ledOn: true,
        ledColor: 'green',
        ledBlinkPeriodMs: 600,
        selected: true,
      },
    });

    await wrapper.trigger('pointerdown', { pointerId: 13, button: 0, isPrimary: true, pointerType: 'mouse' });

    expect(wrapper.classes()).toContain('is-selected');
    expect(wrapper.classes()).toContain('is-pressed');
    expect(wrapper.classes()).toContain('led-blinking');
    expect(wrapper.get('.led-ring').classes()).toContain('led-green');
    expect(wrapper.get('.led-ring').classes()).not.toContain('led-red');
    expect(wrapper.attributes('data-led-on')).toBe('true');
    expect(wrapper.attributes('data-led-color')).toBe('green');
    wrapper.unmount();
  });

  it('accepts resolver-only LED colors and treats off as no emission', async () => {
    const wrapper = mount(HardwareButton, {
      props: { appearance: 'classic', ledOn: true, ledColor: 'pink' },
    });
    expect(wrapper.attributes('data-led-color')).toBe('pink');
    expect(wrapper.get('.led-ring').classes()).toContain('led-pink');

    await wrapper.setProps({ ledColor: 'cyan' });
    expect(wrapper.attributes('data-led-color')).toBe('cyan');
    expect(wrapper.get('.led-ring').classes()).toContain('led-cyan');

    await wrapper.setProps({ ledColor: 'off' });
    expect(wrapper.attributes('data-led-on')).toBe('false');
    expect(wrapper.attributes('data-led-color')).toBe('off');
    expect(wrapper.get('.led-ring').classes()).toContain('led-off');
    expect(wrapper.classes()).not.toContain('led-blinking');
    wrapper.unmount();
  });

  it('preserves Standard legacy active LED behavior when no explicit LED state is supplied', async () => {
    const wrapper = mount(HardwareButton, { props: { active: true, color: 'yellow' } });
    expect(wrapper.get('.led-ring').classes()).toContain('led-yellow');
    wrapper.unmount();
  });

  it('provides pointer hold hooks and emits an opt-in longpress once', async () => {
    vi.useFakeTimers();
    const wrapper = mount(HardwareButton, { props: { longPressMs: 300 } });

    await wrapper.trigger('pointerdown', { pointerId: 14, button: 0, isPrimary: true, pointerType: 'pen' });
    expect(wrapper.emitted('pointer-press')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.emitted('longpress')).toHaveLength(1);
    await wrapper.trigger('pointerup', { pointerId: 14, button: 0 });

    expect(wrapper.emitted('pointer-release')).toHaveLength(1);
    expect(wrapper.emitted('pointer-cancel')).toBeUndefined();
    wrapper.unmount();
  });

  it('cancels a held pointer interaction when the window loses focus', async () => {
    const wrapper = mount(HardwareButton);
    await wrapper.trigger('pointerdown', { pointerId: 15, button: 0, isPrimary: true, pointerType: 'mouse' });

    window.dispatchEvent(new Event('blur'));

    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('release')).toBeUndefined();
    expect(wrapper.emitted('pointer-cancel')).toHaveLength(1);
    wrapper.unmount();
  });
});

describe('HardwareKnob accessibility and keyboard input', () => {
  it('exposes a slider and changes its value with arrow keys', async () => {
    const wrapper = mount(HardwareKnob, { props: { modelValue: 5, min: 0, max: 100, label: 'FREQ' } });
    const knob = wrapper.get('[role="slider"]');

    await knob.trigger('keydown', { key: 'ArrowRight' });

    expect(knob.attributes('tabindex')).toBe('0');
    expect(knob.attributes('aria-valuemin')).toBe('0');
    expect(knob.attributes('aria-valuemax')).toBe('100');
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([6]);
    wrapper.unmount();
  });

  it('removes a disabled knob from keyboard interaction and exposes its reason', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 5, label: 'FREQ', disabled: true, disabledReason: 'Filter unavailable' },
    });
    const knob = wrapper.get('[role="slider"]');

    await knob.trigger('keydown', { key: 'ArrowRight' });

    expect(knob.attributes('aria-disabled')).toBe('true');
    expect(knob.attributes('tabindex')).toBe('-1');
    expect(knob.attributes('title')).toBe('Filter unavailable');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    wrapper.unmount();
  });

  it('keeps relative input opt-in and quantizes a normal drag after its dead zone', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 50, min: 0, max: 100, interactionMode: 'relative', pushable: true },
    });
    const knob = wrapper.get('[role="slider"]');
    await knob.trigger('pointerdown', {
      pointerId: 21, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 20, clientY: 20,
    });

    dispatchPointer(window, 'pointermove', { pointerId: 21, pointerType: 'mouse', clientX: 20, clientY: 16 });
    expect(wrapper.emitted('rotate')).toBeUndefined();
    dispatchPointer(window, 'pointermove', { pointerId: 21, pointerType: 'mouse', clientX: 20, clientY: 12 });
    dispatchPointer(window, 'pointerup', { pointerId: 21, pointerType: 'mouse' });

    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([1]);
    expect(wrapper.emitted('pressRotate')).toBeUndefined();
    expect(wrapper.emitted('press')).toBeUndefined();
    expect(wrapper.emitted('release')).toHaveLength(1);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    wrapper.unmount();
  });

  it('resolves a relative click as press on release and suppresses click after a drag', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 20, interactionMode: 'relative', pushable: true },
    });
    const knob = wrapper.get('[role="slider"]');
    await knob.trigger('pointerdown', {
      pointerId: 22, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });
    expect(wrapper.emitted('press')).toBeUndefined();
    dispatchPointer(window, 'pointerup', { pointerId: 22, pointerType: 'mouse' });
    expect(wrapper.emitted('press')).toHaveLength(1);

    await knob.trigger('pointerdown', {
      pointerId: 23, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });
    dispatchPointer(window, 'pointermove', { pointerId: 23, pointerType: 'mouse', clientX: 0, clientY: -8 });
    dispatchPointer(window, 'pointerup', { pointerId: 23, pointerType: 'mouse' });
    expect(wrapper.emitted('press')).toHaveLength(1);
    expect(wrapper.emitted('rotate')).toHaveLength(1);
    wrapper.unmount();
  });

  it('maps Shift+drag and touch longhold drag to pressRotate', async () => {
    vi.useFakeTimers();
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 10, interactionMode: 'relative', pushable: true },
    });
    const knob = wrapper.get('[role="slider"]');

    await knob.trigger('pointerdown', {
      pointerId: 24, pointerType: 'mouse', button: 0, isPrimary: true,
      clientX: 0, clientY: 0, shiftKey: true,
    });
    dispatchPointer(window, 'pointermove', {
      pointerId: 24, pointerType: 'mouse', clientX: 0, clientY: -8, shiftKey: true,
    });
    dispatchPointer(window, 'pointerup', { pointerId: 24, pointerType: 'mouse' });

    await knob.trigger('pointerdown', {
      pointerId: 25, pointerType: 'touch', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });
    await vi.advanceTimersByTimeAsync(350);
    dispatchPointer(window, 'pointermove', { pointerId: 25, pointerType: 'touch', clientX: 0, clientY: -8 });
    dispatchPointer(window, 'pointerup', { pointerId: 25, pointerType: 'touch' });

    expect(wrapper.emitted('pressRotate')?.map(([delta]) => delta)).toEqual([1, 1]);
    expect(wrapper.emitted('rotate')).toBeUndefined();
    expect(wrapper.emitted('press')).toBeUndefined();
    wrapper.unmount();
  });

  it('maps normal arrows to rotate and Space+arrow to pressRotate', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 50, interactionMode: 'relative', pushable: true },
    });
    const knob = wrapper.get('[role="slider"]');

    await knob.trigger('keydown', { key: 'ArrowRight', repeat: false });
    await knob.trigger('keydown', { key: ' ', repeat: false });
    await knob.trigger('keydown', { key: 'ArrowUp', repeat: false });
    expect(wrapper.emitted('press')).toBeUndefined();
    await knob.trigger('keyup', { key: ' ' });

    expect(wrapper.emitted('rotate')?.map(([delta]) => delta)).toEqual([1]);
    expect(wrapper.emitted('pressRotate')?.map(([delta]) => delta)).toEqual([1]);
    expect(wrapper.emitted('press')).toBeUndefined();
    expect(wrapper.emitted('release')).toHaveLength(1);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    wrapper.unmount();
  });

  it('maps a non-repeating Enter hold to one press/release and Enter+arrow to pressRotate', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 50, interactionMode: 'relative', pushable: true, interactionContextKey: 'menu' },
    });
    const knob = wrapper.get('[role="slider"]');

    await knob.trigger('keydown', { key: 'Enter', repeat: false });
    await knob.trigger('keydown', { key: 'Enter', repeat: true });
    expect(wrapper.emitted('press')).toBeUndefined();
    await knob.trigger('keyup', { key: 'Enter' });
    await knob.trigger('keyup', { key: 'Enter' });
    expect(wrapper.emitted('press')).toHaveLength(1);
    expect(wrapper.emitted('release')).toHaveLength(1);
    expect(wrapper.emitted('press')?.[0]?.[0]).toMatchObject({ source: 'keyboard', gesture: 'press', contextKey: 'menu' });

    await knob.trigger('keydown', { key: 'Enter', repeat: false });
    await knob.trigger('keydown', { key: 'ArrowRight', repeat: false });
    await knob.trigger('keyup', { key: 'Enter' });
    expect(wrapper.emitted('press')).toHaveLength(1);
    expect(wrapper.emitted('release')).toHaveLength(2);
    expect(wrapper.emitted('pressRotate')?.map(([delta]) => delta)).toEqual([1]);
    wrapper.unmount();
  });

  it('emits a push only on Space release and cancels the keyboard hold on blur', async () => {
    const clickWrapper = mount(HardwareKnob, {
      props: { modelValue: 50, interactionMode: 'relative', pushable: true },
    });
    const knob = clickWrapper.get('[role="slider"]');
    await knob.trigger('keydown', { key: ' ', repeat: false });
    expect(clickWrapper.emitted('press')).toBeUndefined();
    await knob.trigger('keyup', { key: ' ' });
    expect(clickWrapper.emitted('press')).toHaveLength(1);
    expect(clickWrapper.emitted('release')).toHaveLength(1);
    clickWrapper.unmount();

    const blurWrapper = mount(HardwareKnob, {
      props: { modelValue: 50, interactionMode: 'relative', pushable: true },
    });
    await blurWrapper.get('[role="slider"]').trigger('keydown', { key: ' ', repeat: false });
    window.dispatchEvent(new Event('blur'));
    expect(blurWrapper.emitted('cancel')?.[0]?.[0]).toBe('blur');
    expect(blurWrapper.emitted('press')).toBeUndefined();
    expect(blurWrapper.emitted('release')).toBeUndefined();
    blurWrapper.unmount();
  });

  it('cancels a relative pointer hold when disabled or unmounted', async () => {
    const disabledWrapper = mount(HardwareKnob, {
      props: { modelValue: 30, interactionMode: 'relative', pushable: true },
    });
    await disabledWrapper.get('[role="slider"]').trigger('pointerdown', {
      pointerId: 28, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });
    await disabledWrapper.setProps({ disabled: true });
    expect(disabledWrapper.emitted('cancel')?.[0]?.[0]).toBe('disabled');
    expect(disabledWrapper.emitted('press')).toBeUndefined();
    disabledWrapper.unmount();

    const unmountWrapper = mount(HardwareKnob, {
      props: { modelValue: 30, interactionMode: 'relative', pushable: true },
    });
    await unmountWrapper.get('[role="slider"]').trigger('pointerdown', {
      pointerId: 29, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });
    unmountWrapper.unmount();
    expect(unmountWrapper.emitted('cancel')?.[0]?.[0]).toBe('unmount');
    expect(unmountWrapper.emitted('press')).toBeUndefined();
  });

  it('cancels a pending press after context change and ignores later pointer events', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 50, interactionMode: 'relative', pushable: true, interactionContextKey: 'track-1' },
    });
    const knob = wrapper.get('[role="slider"]');
    await knob.trigger('pointerdown', {
      pointerId: 26, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });

    await wrapper.setProps({ interactionContextKey: 'track-2' });
    dispatchPointer(window, 'pointerup', { pointerId: 26, pointerType: 'mouse' });

    expect(wrapper.emitted('cancel')?.[0]?.[0]).toBe('context-change');
    expect(wrapper.emitted('press')).toBeUndefined();
    expect(wrapper.emitted('release')).toBeUndefined();
    wrapper.unmount();
  });

  it('cancels relative input on pointercancel without converting it into a click', async () => {
    const wrapper = mount(HardwareKnob, {
      props: { modelValue: 25, interactionMode: 'relative', pushable: true },
    });
    const knob = wrapper.get('[role="slider"]');
    await knob.trigger('pointerdown', {
      pointerId: 27, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 0, clientY: 0,
    });
    dispatchPointer(window, 'pointercancel', { pointerId: 27, pointerType: 'mouse' });

    expect(wrapper.emitted('cancel')?.[0]?.[0]).toBe('pointercancel');
    expect(wrapper.emitted('press')).toBeUndefined();
    expect(wrapper.emitted('release')).toBeUndefined();
    wrapper.unmount();
  });
});

describe('LoopHalo indicator modes', () => {
  const makeContext = () => {
    let saved = 'source-over';
    return {
      canvas: undefined as HTMLCanvasElement | undefined,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createConicGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      globalCompositeOperation: 'source-over',
      fillStyle: undefined as unknown,
      save() { saved = this.globalCompositeOperation; },
      restore() { this.globalCompositeOperation = saved; },
      fills: vi.fn(),
      fillRect(...bounds: number[]) { this.fills(this.globalCompositeOperation, this.fillStyle, ...bounds); },
    };
  };

  const mountHalo = (props: Record<string, unknown>) => {
    const context = makeContext();
    const light = makeContext();
    let nextFrame: FrameRequestCallback | undefined;
    // The unlit lens and trim stay on the visible canvas. The fade masks only the light layer.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const target = context.canvas && context.canvas !== this ? light : context;
      target.canvas = this;
      return target as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(performance, 'now').mockReturnValue(0);
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      nextFrame = callback;
      return 1;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const wrapper = mount(LoopHalo, { props: { trackId: 1, ...props } });
    return { wrapper, context, light, drawFrame: (time: number) => nextFrame?.(time) };
  };

  it('shows the actual measure position independently of the REC/PLAY key color', () => {
    const { wrapper, context, light } = mountHalo({
      appearance: 'classic', indicatorMode: 'STATUS', status: 'PLAYING', statusColor: 'green', readPosition: () => 0.5,
    });

    expect(wrapper.attributes('data-indicator-mode')).toBe('STATUS');
    expect(wrapper.attributes('data-state')).toBe('PLAYING');
    expect(wrapper.attributes('data-indicator-pattern')).toBe('measure-position');
    expect(wrapper.attributes('aria-label')).toBe('Track 1 status PLAYING');
    const gradients = light.createRadialGradient.mock.results;
    expect(gradients[0]?.value.addColorStop).toHaveBeenCalledWith(0, '#ff003300');
    expect(gradients).toHaveLength(17);
    expect(light.arc).toHaveBeenCalledWith(64, 64, 49, 123 * Math.PI / 180, 272.5 * Math.PI / 180);
    expect(light.canvas).not.toBe(context.canvas);
    expect(light.canvas).toMatchObject({ width: 128, height: 128 });
    const mask = light.createConicGradient.mock.results[0]!.value;
    expect(mask.addColorStop).toHaveBeenCalledWith((272.5 - 123) / 360, '#ffffff00');
    expect(light.fills).toHaveBeenCalledWith('destination-in', mask, 0, 0, 128, 128);
    expect(light.globalCompositeOperation).toBe('source-over');
    expect(context.fills).not.toHaveBeenCalled();
    expect(context.drawImage).toHaveBeenCalledWith(light.canvas, 0, 0);
    expect(light.fills).toHaveBeenCalledBefore(context.drawImage);
    expect(context.arc).toHaveBeenCalledWith(64, 64, 61.8, expect.any(Number), expect.any(Number));
    expect(context.arc).toHaveBeenCalledWith(64, 64, 39, expect.any(Number), expect.any(Number));
    expect(wrapper.get('canvas').classes()).not.toContain('state-playing');
    wrapper.unmount();
  });

  it('does not fabricate a measure position when runtime telemetry is unavailable', () => {
    const { wrapper, context } = mountHalo({
      appearance: 'classic', indicatorMode: 'STATUS', status: 'PLAYING',
    });

    expect(wrapper.attributes('data-state')).toBe('PLAYING');
    expect(wrapper.attributes('data-availability')).toBe('unavailable');
    expect(context.drawImage).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it.each(['RECORDING', 'REC_FINISHING'])('blinks the STATUS ring during %s at 84 BPM', status => {
    const { wrapper, context, light, drawFrame } = mountHalo({ appearance: 'classic', status, indicatorMode: 'STATUS' });
    expect(wrapper.attributes('data-indicator-pattern')).toBe('tempo-blink');
    expect(light.createRadialGradient).toHaveBeenCalledTimes(17);
    expect(light.createConicGradient).not.toHaveBeenCalled();
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    const period = 60_000 / 84;
    context.stroke.mockClear();
    drawFrame(period * 0.49);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    drawFrame(period * 0.51);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(context.stroke).toHaveBeenCalledTimes(7);
    drawFrame(period * 0.99);
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    drawFrame(period * 1.01);
    expect(context.drawImage).toHaveBeenCalledTimes(2);
    expect(light.createRadialGradient).toHaveBeenCalledTimes(17);
    wrapper.unmount();
  });

  it.each([
    ['STATUS', 'measure-position'],
    ['LOOP_POSITION', 'loop-position'],
    ['LEVEL', 'level'],
  ])('tracks %s during overdub without blinking or fabricating a lit cell at zero', (indicatorMode, pattern) => {
    let value = 0.25;
    const { wrapper, context, light, drawFrame } = mountHalo({
      appearance: 'classic', status: 'OVERDUBBING', indicatorMode,
      ...(indicatorMode === 'LEVEL' ? { readLevel: () => value } : { readPosition: () => value }),
    });
    expect(wrapper.attributes('data-indicator-pattern')).toBe(pattern);
    const start = 123 * Math.PI / 180;
    expect(light.arc).toHaveBeenCalledWith(64, 64, 49, start, 196 * Math.PI / 180);
    drawFrame(400); // Inside the dark half of the recording blink.
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    value = 0.5;
    drawFrame(450);
    expect(light.arc).toHaveBeenCalledWith(64, 64, 49, start, 272.5 * Math.PI / 180);
    expect(context.drawImage).toHaveBeenCalledTimes(2);
    value = 0;
    drawFrame(500);
    expect(context.clearRect).toHaveBeenCalledTimes(3);
    expect(context.drawImage).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('clamps normalized loop position and exposes an accessible percentage', () => {
    const { wrapper, light } = mountHalo({
      appearance: 'classic', indicatorMode: 'LOOP_POSITION', status: 'OVERDUBBING', position: 1.4,
    });

    expect(wrapper.attributes('data-availability')).toBe('available');
    expect(wrapper.attributes('aria-label')).toBe('Track 1 loop position 100 percent');
    expect(light.createRadialGradient).toHaveBeenCalledTimes(17);
    const arcArgs = light.arc.mock.calls[0]!;
    // A full sweep leaves a 66-degree gap centered below the button.
    expect(arcArgs[4] - arcArgs[3]).toBeCloseTo(Math.PI * 294 / 180);
    wrapper.unmount();
  });

  it.each(['STATUS', 'LOOP_POSITION', 'LEVEL'] as const)('advances the Classic %s display by one mapped cell at a time', indicatorMode => {
    let value = 0.13;
    const readValue = () => value;
    const { wrapper, context, light, drawFrame } = mountHalo({
      appearance: 'classic',
      indicatorMode,
      status: 'PLAYING',
      ...(indicatorMode === 'LEVEL' ? { readLevel: readValue, simulated: true } : { readPosition: readValue }),
    });
    const start = 123 * Math.PI / 180;
    expect(light.arc).toHaveBeenCalledWith(64, 64, 49, start, 176.5 * Math.PI / 180);

    light.arc.mockClear();
    value = 0.18;
    drawFrame(16);
    expect(light.arc).not.toHaveBeenCalled();
    expect(context.drawImage).toHaveBeenCalledTimes(1);

    value = 0.19;
    drawFrame(32);
    expect(light.arc).toHaveBeenCalledWith(64, 64, 49, start, 196 * Math.PI / 180);
    expect(context.drawImage).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('does not fabricate a level when no meter data is provided', () => {
    const { wrapper, context } = mountHalo({
      appearance: 'classic', indicatorMode: 'LEVEL', status: 'PLAYING', level: null,
    });

    expect(wrapper.attributes('data-indicator-mode')).toBe('LEVEL');
    expect(wrapper.attributes('data-availability')).toBe('unavailable');
    expect(wrapper.attributes('aria-label')).toBe('Track 1 level unavailable');
    expect(wrapper.attributes('data-visual-mapping')).toBe('engineering-approximation');
    expect(context.drawImage).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
