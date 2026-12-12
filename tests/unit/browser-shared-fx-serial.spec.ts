import { describe, expect, it } from 'vitest';
import { BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { createMockAudioContext } from '../helpers/audioTestUtils';

/** A unity insert represents a bypassed slot. Web Audio deduplicates identical
 * connections, but sums distinct paths that reach the same destination. */
class UnityNode {
    readonly targets = new Set<UnityNode>();
    connect(target: UnityNode) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
    render(signal: number, tail: UnityNode): number {
        if (this === tail) return signal;
        let output = 0;
        for (const node of this.targets) output += node.render(signal, tail);
        return output;
    }
}

describe('Browser shared FX serial routing', () => {
    it.each(['input', 'track'] as const)('keeps exactly one %s path after hydrating A–D and swapping DIST → EQ → DIST', location => {
        const engine = new BrowserAudioEngine({
            context: createMockAudioContext(), loadDevicePreferences: false, deferTransportBpmChangeSubscription: true,
        });
        const input = new UnityNode();
        const output = new UnityNode();
        Object.assign(engine, {
            [location === 'input' ? 'inputFxChain' : 'outputFxChain']: { input, output },
            createFxInstance: () => {
                const node = new UnityNode();
                return { input: node, output: node, dispose: () => node.disconnect() };
            },
        });
        for (const [index, name] of ['DIST', 'FILTER', 'DELAY', 'REVERB'].entries()) {
            engine.setFxType(location, index, name);
        }
        expect.soft(input.render(0.1, output)).toBeCloseTo(0.1, 6);
        for (const next of ['EQ', 'DIST']) {
            engine.setFxType(location, 0, next);
            expect.soft(input.render(0.1, output)).toBeCloseTo(0.1, 6);
        }
        for (const index of [1, 3, 0, 2]) {
            engine.setFxType(location, index, 'NONE');
            expect.soft(input.render(0.1, output)).toBeCloseTo(0.1, 6);
        }
    });
});
