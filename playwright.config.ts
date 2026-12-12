import { defineConfig } from '@playwright/test';

const chromiumExecutablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
// The optional parallel run uses a single lane for all tests sharing the
// loopback audio host. No test runs under both projects.
const hostSpecs = /(?:^|[\\/])(?:native-[^/\\]+|browser-native-project-archive-v2|classic-fx-mouse-drag|replica-ui|web-language-settings|app)\.spec\.ts$/;
const parallel = process.env.RC505_E2E_PARALLEL === '1';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  // Native bridge integration specs launch a local simulation host on the
  // same fixed loopback port. Keep that suite serial whenever the host is
  // enabled so separate spec files cannot race to bind the same port.
  ...(parallel ? {
    workers: 3,
    projects: [
      { name: 'host', testMatch: hostSpecs, workers: 1 },
      { name: 'browser', testIgnore: hostSpecs },
    ],
  } : process.env.NATIVE_BRIDGE_SIMULATION_EXECUTABLE ? { workers: 1 } : {}),
  use: {
    baseURL: 'http://127.0.0.1:4174',
    headless: true,
    permissions: ['microphone'],
    launchOptions: {
      ...(chromiumExecutablePath ? { executablePath: chromiumExecutablePath } : {}),
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
    },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/serve-e2e.mjs',
    url: 'http://127.0.0.1:4174/__rc505_ready',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
