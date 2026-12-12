import { packRc505Settings, type Rc505Settings, unpackRc505Settings } from './rc505Settings';
import type { BrowserWasmRack } from './wasm/BrowserWasmRack';
import type { BrowserMemoryConfiguration } from './BrowserRc505Memory';

export interface BrowserRc505Clock {
    bpm: number;
    beatsPerBar: number;
    rhythmOrigin?: number;
    externalClock?: boolean;
}

/** Clock changes and authored settings share a worklet command. Publish only
 * values the audio thread has confirmed, never a UI-side target or a stale ack. */
export async function configureBrowserRc505(
    rack: BrowserWasmRack, settings: Rc505Settings, recordPlay: BrowserMemoryConfiguration['recordPlay'],
    clock: BrowserRc505Clock, originalBpms?: number[],
): Promise<Rc505Settings> {
    const values = packRc505Settings(settings);
    if (!unpackRc505Settings(values)) throw new RangeError('Invalid RC-505 playback settings.');
    const receipt = await rack.command({
        type: 'rc505Settings', values, ...clock,
        quantize: recordPlay.quantize === 'MEASURE', recToDub: recordPlay.recAction === 'REC->DUB',
        ...(originalBpms ? { originalBpms } : {}),
    });
    const confirmed = unpackRc505Settings(receipt.rc505Settings);
    if (!confirmed || !values.every((value, index) => value === receipt.rc505Settings![index])) {
        throw new Error('The WASM rack did not confirm RC-505 playback settings.');
    }
    return confirmed;
}
