import { expect, test } from '@playwright/test';

test('Native uses one explicit four-field route for record and playback', async ({ page }) => {
  const asio = { backend: 'ASIO', id: 'ASIO:RC-505mk2', deviceId: 'ASIO:7',
    name: 'RC-505mk2', channels: 4, channelNames: ['MAIN', 'MAIN(R)', 'SUB1', 'SUB1(R)'], sampleRates: [48000] };
  const output = { backend: 'WASAPI', id: 'WASAPI:10', deviceId: 'WASAPI:10',
    name: 'Independent test output', channels: 2, sampleRates: [48000] };
  const posts: Array<{ path: string; body: Record<string, unknown> | null }> = [];
  let applied: Record<string, unknown> = {};
  let running = false;
  await page.route('http://127.0.0.1:18755/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      posts.push({ path, body });
      if (path === '/v1/config/apply') applied = body;
      if (path === '/v1/engine/start') running = true;
    }
    const status = {
      ok: true, engineRunning: running, bridgeHealthy: true, backend: 'WASAPI', state: 'Empty',
      inputDeviceId: '', outputDeviceId: '', inputDeviceName: '', outputDeviceName: '',
      nativeLooperTrackCount: 5, sampleRate: 48000, bufferFrames: 128,
      standaloneAudio: { waitingForConfiguration: !running }, ...applied,
    };
    const json = path === '/v1/audio/routes' ? { ok: true, inputs: [asio], outputs: [output] }
      : path === '/v1/devices' ? { ok: true, backends: ['ASIO', 'WASAPI'], inputsByBackend: {}, outputsByBackend: {},
        defaultInputIdByBackend: {}, defaultOutputIdByBackend: {}, bufferOptions: [128] } : status;
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json });
  });

  await page.goto('/?audio=native&ui=classic');
  // Native starts with the default route before the explicit four-field edit.
  await expect.poll(() => posts.map(post => post.path)).toEqual(['/v1/config/apply', '/v1/engine/start']);
  expect(posts[0]?.body).toMatchObject({ inputDeviceId: '', outputDeviceId: '', monitoringEnabled: true });
  posts.length = 0;
  await page.getByText('SETTINGS', { exact: true }).click();
  await page.getByRole('button', { name: 'AUDIO SETTINGS', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'NATIVE AUDIO SETTINGS' });
  const input = settings.getByLabel('INPUT INTERFACE', { exact: true });
  const inputChannels = settings.getByLabel('INPUT CHANNELS', { exact: true });
  const outputInterface = settings.getByLabel('OUTPUT INTERFACE', { exact: true });
  const outputChannels = settings.getByLabel('OUTPUT CHANNELS', { exact: true });
  const apply = settings.getByTestId('apply-native-device-settings');
  await expect(input).toHaveValue('');
  await expect(outputInterface).toHaveValue('');
  await expect(apply).toBeDisabled();

  await input.selectOption(asio.id);
  await expect(inputChannels.locator('option[value="3:2"]')).toHaveText('SUB1 · 3/4 (STEREO)');
  await inputChannels.selectOption('3:2');
  await outputInterface.selectOption(output.id);
  await expect(outputChannels).toHaveValue('');
  await expect(apply).toBeDisabled();
  await outputChannels.selectOption('2:1');
  expect(posts).toEqual([]);

  await apply.click();
  // The already-running engine applies the selected route without a second start.
  await expect.poll(() => posts.map(post => post.path)).toEqual(['/v1/config/apply']);
  expect(posts[0]?.body).toMatchObject({
    backend: 'ASIO', inputDeviceId: 'ASIO:7', inputChannel: 3, inputChannelCount: 2,
    outputBackend: 'WASAPI', outputDeviceId: 'WASAPI:10', outputChannel: 2, outputChannelCount: 1,
    monitoringEnabled: true,
  });
  await expect(inputChannels).toHaveValue('3:2');
  await expect(outputChannels).toHaveValue('2:1');
  await settings.getByRole('button', { name: 'Close audio settings' }).first().click();
  await expect(settings).toBeHidden();
  await expect(page.locator('.status-pill')).toContainText('NATIVE AUDIO READY');
  expect(posts).toHaveLength(1);
});
