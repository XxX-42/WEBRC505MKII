// The control cells are [stop requested, published frames]. Only the
// processor publishes frames, after both channels of the current block.
class BrowserPerformanceRecorderProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const { control, pcm, capacity } = processorOptions;
    this.control = new Int32Array(control);
    this.left = new Float32Array(pcm, 0, capacity);
    this.right = new Float32Array(pcm, capacity * Float32Array.BYTES_PER_ELEMENT, capacity);
    this.frames = 0;
    this.stopped = false;
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    if (Atomics.load(this.control, 0) !== 0) return this.finish('stopped');

    // The muted output supplies the quantum size even if all input nodes are
    // inactive. Its buffers stay zero. Silence is part of the captured timeline.
    const frames = Math.min(outputs[0][0].length, this.left.length - this.frames);
    const input = inputs[0];
    const left = input[0];
    const right = input[1] ?? left;
    const start = this.frames;
    for (let frame = 0; frame < frames; frame++) {
      this.left[start + frame] = left?.[frame] ?? 0;
      this.right[start + frame] = right?.[frame] ?? 0;
    }
    this.frames += frames;
    Atomics.store(this.control, 1, this.frames);
    if (start === 0 && frames > 0) this.port.postMessage('started');
    if (this.frames === this.left.length) return this.finish('limit');
    return true;
  }

  finish(reason) {
    this.stopped = true;
    this.port.postMessage(reason);
    return false;
  }
}

registerProcessor('rc505-browser-performance-recorder', BrowserPerformanceRecorderProcessor);
