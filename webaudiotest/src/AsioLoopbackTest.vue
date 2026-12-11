<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { controlAsioMonitor, waitForAsioRelease } from './asioInputMonitor'

const bridgeUrl = 'http://127.0.0.1:17755/v1/asio'
const standardBuffers = [32, 64, 128, 256, 512, 1024, 2048, 4096, 8192]
const devices = ref([])
const deviceName = ref('')
const inputChannel = ref(1)
const outputChannel = ref(1)
const sampleRate = ref(48000)
const bufferFrames = ref(64)
const loading = ref(false)
const testing = ref(false)
const monitorState = ref('idle')
const monitorOutput = ref('')
const monitorLatencyMs = ref(null)
const monitorBufferFrames = ref(null)
const bufferRange = ref(null)
const monitoring = computed(() => monitorState.value !== 'idle')
const monitorTransition = computed(() => monitoring.value && monitorState.value !== 'playing')
let monitorController
let settingsController
let disposed = false
const result = ref(null)
const error = ref('')
const device = computed(() => devices.value.find((item) => item.name === deviceName.value))
const bufferOptions = computed(() => {
  const range = bufferRange.value
  if (!range) return standardBuffers
  const { minimum, maximum, preferred, granularity } = range
  const supported = []
  if (granularity === -1) {
    for (let frames = minimum; frames <= Math.min(maximum, 8192); frames *= 2) supported.push(frames)
  } else {
    supported.push(...standardBuffers.filter((frames) =>
      frames >= minimum && frames <= maximum && (granularity === 0 || frames % granularity === 0)))
  }
  return [...new Set([minimum, preferred, maximum, ...supported])]
    .filter((frames) => frames <= 8192)
    .sort((a, b) => a - b)
})

async function request(path, options) {
  let response
  try {
    response = await fetch(bridgeUrl + '/loopback' + path, { ...options, signal: AbortSignal.timeout(15000) })
  } catch {
    throw new Error('无法连接原生 ASIO 桥接，或请求已超时。')
  }
  const body = await response.json().catch(() => null)
  if (response.status === 404) throw new Error('当前原生桥接版本没有 ASIO 往返测试接口。')
  if (!response.ok || !body?.ok) throw new Error(body?.error || '原生 ASIO 桥接返回了错误。')
  return body
}

function selectDevice() {
  inputChannel.value = 1
  outputChannel.value = 1
  const rates = device.value?.sampleRates ?? []
  sampleRate.value = rates.includes(48000) ? 48000 : rates[0]
  bufferRange.value = null
  result.value = null
  error.value = ''
}

async function loadDevices() {
  loading.value = true
  error.value = ''
  result.value = null
  bufferRange.value = null
  try {
    const data = await request('/devices')
    devices.value = data.devices
    if (!device.value) {
      deviceName.value = devices.value[0]?.name ?? ''
      selectDevice()
    } else if (!device.value.sampleRates.includes(sampleRate.value) ||
               inputChannel.value > device.value.inputChannels ||
               outputChannel.value > device.value.outputChannels) {
      selectDevice()
    }
  } catch (cause) {
    devices.value = []
    error.value = cause.message
  } finally {
    loading.value = false
  }
}

async function runTest() {
  testing.value = true
  error.value = ''
  result.value = null
  try {
    result.value = await request('', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceName: deviceName.value,
        inputChannel: inputChannel.value,
        outputChannel: outputChannel.value,
        sampleRate: sampleRate.value,
        bufferFrames: bufferFrames.value,
      }),
    })
  } catch (cause) {
    error.value = cause.message
  } finally {
    testing.value = false
  }
}

function toggleMonitor() {
  if (monitorController) {
    monitorState.value = 'stopping'
    monitorController.abort()
    return
  }
  void startMonitor()
}

function onBufferChange() {
  result.value = null
  if (monitorState.value === 'playing' && bufferFrames.value !== monitorBufferFrames.value) {
    monitorState.value = 'switching'
    monitorController.abort()
  }
}

function openDriverSettings() {
  result.value = null
  if (monitorController) {
    monitorState.value = 'driver-settings'
    monitorController.abort()
    return
  }
  void editDriverSettings(false)
}

async function editDriverSettings(resume) {
  const controller = new AbortController()
  settingsController = controller
  monitorState.value = 'driver-settings'
  error.value = ''
  try {
    const response = await fetch(bridgeUrl + '/rc505/settings', { method: 'POST', signal: controller.signal })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.ok) throw new Error(body?.error || '无法打开 RC-505mk2 驱动设置。')
    bufferRange.value = null
    bufferFrames.value = 0
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause.message
  } finally {
    settingsController = undefined
    monitorState.value = 'idle'
    if (resume && !disposed) void startMonitor(null, error.value)
  }
}

async function startMonitor(fallbackBuffer = null, notice = '') {
  const controller = new AbortController()
  monitorController = controller
  monitorState.value = 'connecting'
  error.value = ''
  let failure = ''
  try {
    await controlAsioMonitor(bridgeUrl + '/monitor', {
      deviceName: deviceName.value,
      inputChannel: inputChannel.value,
      sampleRate: sampleRate.value,
      bufferFrames: bufferFrames.value,
    }, controller.signal, (status) => {
      if (controller.signal.aborted) return
      if (status.outputDevice) {
        monitorOutput.value = status.outputDevice
        monitorBufferFrames.value = status.inputBufferFrames
        bufferRange.value = status.inputBufferRange ?? null
        // Keep the selected value aligned with the buffer the driver opened.
        if (bufferRange.value && !bufferOptions.value.includes(bufferFrames.value)) {
          bufferFrames.value = status.inputBufferFrames
        }
        monitorState.value = 'playing'
        if (notice) error.value = notice
      }
      monitorLatencyMs.value = Number.isFinite(status.nativeLatencyMs) ? status.nativeLatencyMs : null
    })
  } catch (cause) {
    if (!controller.signal.aborted) {
      failure = cause.message
      error.value = failure
    }
  } finally {
    const switching = monitorState.value === 'switching'
    const editing = monitorState.value === 'driver-settings'
    const previousBuffer = monitorBufferFrames.value
    const restore = failure && fallbackBuffer !== null && fallbackBuffer !== bufferFrames.value
    let released = true
    if (!disposed && (monitorState.value === 'stopping' || switching || editing || restore)) {
      try {
        await waitForAsioRelease(bridgeUrl + '/loopback/devices')
      } catch (cause) {
        released = false
        error.value = cause.message
      }
    }
    monitorController = undefined
    monitorOutput.value = ''
    monitorLatencyMs.value = null
    monitorBufferFrames.value = null
    monitorState.value = 'idle'
    if (released && !disposed && switching) void startMonitor(previousBuffer)
    if (released && !disposed && editing) void editDriverSettings(true)
    if (released && !disposed && restore) {
      bufferFrames.value = fallbackBuffer
      void startMonitor(null, `切换失败，监听已恢复到 ${fallbackBuffer} 帧。${failure}`)
    }
  }
}

onMounted(loadDevices)
onBeforeUnmount(() => {
  disposed = true
  monitorController?.abort()
  settingsController?.abort()
})
</script>

<template>
  <section aria-labelledby="asio-heading">
    <h2 id="asio-heading">ASIO 往返延迟</h2>
    <p>开始前，把所选输出接回所选输入，并关闭输入直通监听。</p>
    <button type="button" :disabled="loading || testing || monitoring" @click="loadDevices">
      {{ loading ? '正在检测…' : '刷新 ASIO 设备' }}
    </button>

    <form v-if="device" @submit.prevent="runTest">
      <fieldset :disabled="loading || testing || monitorTransition">
        <label class="asio-device">
          ASIO 设备
          <select v-model="deviceName" :disabled="monitoring" @change="selectDevice">
            <option v-for="item in devices" :key="item.name" :value="item.name">{{ item.name }}</option>
          </select>
        </label>
        <label>
          输出通道
          <input v-model.number="outputChannel" type="number" min="1" :max="device.outputChannels"
            :disabled="monitoring" required @input="result = null" />
        </label>
        <label>
          输入通道
          <input v-model.number="inputChannel" type="number" min="1" :max="device.inputChannels"
            :disabled="monitoring" required @input="result = null" />
        </label>
        <label>
          采样率
          <select v-model="sampleRate" :disabled="monitoring" @change="result = null; bufferRange = null">
            <option v-for="rate in device.sampleRates" :key="rate" :value="rate">{{ rate }} Hz</option>
          </select>
        </label>
        <label>
          请求缓冲区
          <select v-model="bufferFrames" :disabled="bufferOptions.length <= 1" @change="onBufferChange">
            <option v-if="!bufferRange || bufferOptions.length > 1" :value="0">驱动默认</option>
            <option v-for="frames in bufferOptions" :key="frames" :value="frames">{{ frames }} 帧</option>
          </select>
          <small v-if="bufferRange && bufferOptions.length === 1">驱动当前只接受 {{ bufferOptions[0] }} 帧</small>
          <small v-else-if="monitorState === 'playing'">更改时会短暂重开监听</small>
        </label>
      </fieldset>

      <div class="asio-actions">
        <button type="submit" :disabled="loading || testing || monitoring">
          {{ testing ? '正在测量…' : '开始 ASIO 测试' }}
        </button>
        <button type="button"
          :disabled="loading || testing || (monitorTransition && monitorState !== 'connecting')"
          :aria-pressed="monitoring" @click="toggleMonitor">
          {{ monitorState === 'switching' ? '正在切换缓冲区…' : monitorState === 'stopping' ? '正在停止…' : monitoring ? '停止监听' : '开始监听' }}
        </button>
        <button v-if="deviceName === 'RC-505mk2'" type="button"
          :disabled="loading || testing || monitorTransition" @click="openDriverSettings">
          驱动缓冲区设置
        </button>
      </div>
      <p v-if="monitorState === 'connecting'" role="status">正在打开 ASIO 输入和 Realtek 输出…</p>
      <p v-if="monitorState === 'driver-settings'" role="status">
        在 BOSS 驱动窗口调整 Audio Buffer Size，点 Apply 后关闭窗口。
      </p>
      <template v-if="monitorState === 'playing'">
        <p role="status">输入通道 {{ inputChannel }} → {{ monitorOutput }}</p>
        <p>实际 ASIO 缓冲区 <output aria-label="实际 ASIO 缓冲区">{{ monitorBufferFrames }} 帧</output></p>
        <p>
          单程延迟（软件实测）
          <output aria-live="off" aria-label="ASIO 单程监听延迟">
            {{ monitorLatencyMs === null ? '测量中…' : `${monitorLatencyMs.toFixed(2)} ms` }}
          </output>
          <br />
          <small>从 ASIO 输入回调到 WASAPI 输出回调</small>
        </p>
      </template>
    </form>
    <p v-else-if="!loading && !error">没有检测到同时支持输入和输出的 ASIO 设备。</p>

    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="result">
      往返延迟 <output aria-label="ASIO 往返延迟">{{ result.latencyMs.toFixed(3) }} ms</output>
      <small>（{{ result.sampleRate }} Hz，实际缓冲区 {{ result.bufferFrames }} 帧）</small>
    </p>
  </section>
</template>

<style scoped>
section {
  margin-top: 2rem;
  padding-top: 1rem;
  border-top: 1px solid #d9dfe7;
}

fieldset {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  min-inline-size: 0;
  margin: 1rem 0;
  padding: 0;
  border: 0;
}

label {
  display: grid;
  gap: 0.25rem;
}

.asio-device {
  grid-column: 1 / -1;
}

.asio-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

input,
select {
  box-sizing: border-box;
  width: 100%;
  padding: 0.35rem;
  font: inherit;
}

output {
  font-weight: 700;
}
</style>
