import type { InjectionKey, Ref } from 'vue';

export const DEFAULT_CLEAR_FLASH_STEP_MS = 120;
export const classicClearFlashTiming: InjectionKey<Readonly<Ref<number>>> = Symbol('Classic clear flash timing');
