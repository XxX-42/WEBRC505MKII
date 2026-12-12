import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// A source-only checkout can still run the legacy browser engine. Enable
// the shared engine as a unit so FX and transport cannot silently diverge.
const wasmReady = ['dsp.wasm', 'pitch.wasm', 'rack.wasm', 'rack.mjs'].every(file =>
  existsSync(fileURLToPath(new URL('./public/worklets/rc505-browser-' + file, import.meta.url))))

// https://vite.dev/config/
export default defineConfig({
  define: {
    'import.meta.env.VITE_BROWSER_WASM_DEFAULT': JSON.stringify(
      process.env.VITE_BROWSER_WASM_DEFAULT ?? (wasmReady && !process.env.VITEST ? '1' : '0')),
  },
  plugins: [
    vue(),
  ],
  // Vue is the app's only runtime bare dependency; add new ones to include.
  optimizeDeps: {
    include: ['vue'],
    noDiscovery: true,
  },
  server: {
    // Native build and benchmark outputs are not frontend inputs.
    watch: {
      ignored: ['**/.tools/**', '**/native-mvp/build*/**', '**/bench/results/**', '**/golden-master/**',
        '**/hil-captures/**', '**/bench/hardware/results/**', '**/bench/audio-parity/results/**', '**/bench/**/*.wav'],
    },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup/vitest.setup.ts'],
    include: ['tests/unit/**/*.spec.ts'],
    restoreMocks: true,
    clearMocks: true,
    // Each file loads the complete DSP/UI module graph in an isolated jsdom.
    // Bound transform contention without increasing any test's time budget.
    maxWorkers: 4,
  },
  build: {
    rollupOptions: {
      // Keep the standalone LIVE_MONO factory and its bundled AudioWorklet in
      // every production build, even before a TrackAudio host opts into it.
      preserveEntrySignatures: 'strict',
      input: {
        app: 'index.html',
        liveMonoPitch: 'src/audio/pitch/liveMonoNode.ts',
      },
    },
  },
})
