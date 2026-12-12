import { expect, it } from 'vitest';
import { cppFxParameters } from '../../src/audio/wasm/cppFxWorklet';

it.each([[4, 4], [5, 4], [6, 8], [8, 8], [12, 12]])(
  'restores saved PHASER stage value %i to %i without editing the archive',
  (saved, rendered) => {
    const parameters = Object.freeze({ phaserStages: saved, mix: 0.35 });
    expect(cppFxParameters('phaser', parameters)).toMatchObject({ stages: rendered, wet_mix: 0.35 });
    expect(parameters.phaserStages).toBe(saved);
  },
);
