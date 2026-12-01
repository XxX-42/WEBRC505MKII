import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

interface RecorderProcessor {
  port: { messages: string[] };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

interface RecorderConstructor {
  new (options: { processorOptions: { control: SharedArrayBuffer; pcm: SharedArrayBuffer; capacity: number } }): RecorderProcessor;
}

function createRecorder(capacity: number) {
  let Processor: RecorderConstructor | undefined;
  class Worklet {
    port = { messages: [] as string[], postMessage(message: string) { this.messages.push(message); } };
  }
  const source = readFileSync(resolve(process.cwd(), 'public/worklets/browser-performance-recorder.js'), 'utf8');
  runInNewContext(source, {
    AudioWorkletProcessor: Worklet,
    registerProcessor: (name: string, processor: RecorderConstructor) => {
      if (name === 'rc505-browser-performance-recorder') Processor = processor;
    },
  });
  if (!Processor) throw new Error('Performance recorder processor was not registered');
  const control = new Int32Array(new SharedArrayBuffer(8));
  const pcm = new SharedArrayBuffer(capacity * 8);
  const processor = new Processor({ processorOptions: { control: control.buffer, pcm, capacity } });
  const render = (frames: number, channels: number[][]) => {
    const output = new Float32Array(frames);
    const keep = processor.process([channels.map(channel => Float32Array.from(channel))], [[output]]);
    expect(output.every(sample => sample === 0)).toBe(true);
    return keep;
  };
  return { processor, render, control, pcm: new Float32Array(pcm) };
}

describe('Browser Master performance recorder worklet', () => {
  it('commits both channels and audio-clock silence through the exact last capacity frame', () => {
    const recorder = createRecorder(7);
    expect(recorder.render(2, [])).toBe(true);
    expect(recorder.control[1]).toBe(2);
    expect(recorder.render(3, [[1, 2, 3], [-1, -2, -3]])).toBe(true);
    expect(recorder.control[1]).toBe(5);
    expect(recorder.render(4, [[4, 5, 6, 7], [-4, -5, -6, -7]])).toBe(false);
    expect(recorder.control[1]).toBe(7);
    expect([...recorder.pcm]).toEqual([0, 0, 1, 2, 3, 4, 5, 0, 0, -1, -2, -3, -4, -5]);
    expect(recorder.processor.port.messages).toEqual(['started', 'limit']);
    expect(recorder.render(3, [[10, 11, 12]])).toBe(false);
    expect(recorder.control[1]).toBe(7);
  });

  it('leaves committed PCM intact when STOP arrives at the next render boundary', () => {
    const recorder = createRecorder(6);
    expect(recorder.render(2, [[0.125, 0.25], [-0.5, -0.75]])).toBe(true);
    Atomics.store(recorder.control, 0, 1);
    expect(recorder.render(3, [[9, 10, 11]])).toBe(false);
    expect(recorder.control[1]).toBe(2);
    expect([...recorder.pcm]).toEqual([0.125, 0.25, 0, 0, 0, 0, -0.5, -0.75, 0, 0, 0, 0]);
    expect(recorder.processor.port.messages).toEqual(['started', 'stopped']);
  });
});
