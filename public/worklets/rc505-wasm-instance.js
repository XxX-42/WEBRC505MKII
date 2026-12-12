export function instantiateRc505Dsp(module) {
    const wasi = {
        proc_exit: code => { throw new Error(`C++ DSP WASM exited (${code})`); },
        fd_close: () => 8,
        fd_seek: () => 8,
        fd_write: () => 8,
    };
    const instance = new WebAssembly.Instance(module, {
        env: { emscripten_notify_memory_growth() {} },
        wasi_snapshot_preview1: wasi,
    });
    instance.exports._initialize?.();
    return instance.exports;
}
