/** The isolated E2E Vite mode never connects to a user's running audio host. */
export function nativeBridgeEndpoint(mode = import.meta.env.MODE): string {
  if (mode === 'e2e') return 'http://127.0.0.1:18755';
  const isolatedPort = import.meta.env.VITE_RC505_NATIVE_HOST_PORT;
  if (isolatedPort === undefined || isolatedPort === '') return 'http://127.0.0.1:17755';
  if (!/^[1-9][0-9]*$/.test(isolatedPort) || Number(isolatedPort) > 65535) {
    throw new Error('The configured Native host port must be an integer from 1 to 65535.');
  }
  return `http://127.0.0.1:${isolatedPort}`;
}
