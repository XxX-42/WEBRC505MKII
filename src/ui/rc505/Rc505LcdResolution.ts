import type { InjectionKey, Ref } from 'vue';

export const RC505_LCD_RESOLUTIONS = [1, 2, 4, 8, 16] as const;
export type Rc505LcdResolution = (typeof RC505_LCD_RESOLUTIONS)[number];
export const rc505LcdDisplaySettings: InjectionKey<{
  resolution: Readonly<Ref<Rc505LcdResolution>>;
  faceplateZoom: Readonly<Ref<number>>;
}> = Symbol('RC505 LCD display settings');
