export async function controlAsioMonitor(url, config, signal, onStatus) {
  const connection = new AbortController()
  const timeout = setTimeout(() => connection.abort(), 15000)
  let reader
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
      signal: AbortSignal.any([signal, connection.signal]),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new Error(body?.error || '无法打开原生 ASIO 监听。')
    }
    if (!response.headers.get('Content-Type')?.startsWith('application/x-ndjson') || !response.body) {
      throw new Error('请使用支持原生直通监听的桥接版本。')
    }

    reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ''
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) throw new Error('ASIO 到 Realtek 的监听已断开。')
      const lines = (pending + value).split('\n')
      pending = lines.pop()
      for (const line of lines) {
        const status = JSON.parse(line)
        if (status.outputDevice) clearTimeout(timeout)
        onStatus(status)
      }
    }
  } finally {
    clearTimeout(timeout)
    connection.abort()
    reader?.releaseLock()
  }
}

export async function waitForAsioRelease(devicesUrl) {
  const signal = AbortSignal.timeout(3000)
  while (!signal.aborted) {
    const response = await fetch(devicesUrl, { signal })
    if (response.ok) return
    if (response.status !== 409) break
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error('等待 ASIO 设备释放超时，请稍后再试。')
}
