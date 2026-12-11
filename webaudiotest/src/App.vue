<script setup>
import { ref } from 'vue'
import AsioLoopbackTest from './AsioLoopbackTest.vue'

const metrics = ref(null)
const error = ref('')
const testing = ref(false)

async function runTest() {
  testing.value = true
  metrics.value = null
  error.value = ''

  try {
    const audioContext = new AudioContext({
      latencyHint: 'interactive',
      sampleRate: 48000,
      renderSizeHint: 64,
    })

    try {
      await audioContext.resume()

      // resume() can resolve before the audio device starts rendering.
      const renderDeadline = performance.now() + 500
      while (audioContext.currentTime === 0 && performance.now() < renderDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }

      const result = {
        sampleRate: { value: audioContext.sampleRate, unit: 'Hz' },
        renderQuantumSize: { value: audioContext.renderQuantumSize, unit: '帧' },
        baseLatencyMs: { value: audioContext.baseLatency * 1000, unit: 'ms' },
        outputLatencyMs: { value: audioContext.outputLatency * 1000, unit: 'ms' },
      }

      console.table(result)
      metrics.value = result
    } finally {
      await audioContext.close()
    }
  } catch (cause) {
    error.value = cause.message
  } finally {
    testing.value = false
  }
}

function formatMetric({ value, unit }) {
  if (!Number.isFinite(value)) return '不可用'
  const displayValue = unit === 'ms' ? value.toFixed(3) : value
  return `${displayValue} ${unit}`
}
</script>

<template>
  <main>
    <h1>Web Audio 测试</h1>
    <p><code>interactive</code> · 48,000 Hz · 64 帧</p>
    <button type="button" :disabled="testing" @click="runTest">
      {{ testing ? '测试中…' : '开始测试' }}
    </button>

    <table v-if="metrics" aria-label="AudioContext 测量结果">
      <tbody>
        <tr v-for="(metric, name) in metrics" :key="name">
          <th scope="row">{{ name }}</th>
          <td>{{ formatMetric(metric) }}</td>
        </tr>
      </tbody>
    </table>
    <p v-if="error" role="alert">测试失败：{{ error }}</p>
    <AsioLoopbackTest />
  </main>
</template>

<style>
body {
  margin: 0;
  color: #20242a;
  background: #f6f8fa;
  font-family: system-ui, sans-serif;
}

main {
  width: min(32rem, calc(100% - 2rem));
  margin: 3rem auto;
}

button {
  padding: 0.5rem 1rem;
  font: inherit;
}

table {
  width: 100%;
  margin-top: 1.5rem;
  border-collapse: collapse;
  background: white;
  font-family: ui-monospace, monospace;
  font-size: 0.875rem;
}

th,
td {
  padding: 0.625rem 0.75rem;
  border: 1px solid #d9dfe7;
  text-align: left;
}
</style>
