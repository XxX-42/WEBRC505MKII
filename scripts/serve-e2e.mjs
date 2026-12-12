import { createServer } from 'vite';

// A generated report, screenshot or native build must never reload an
// in-flight audio test or create two timestamped AudioEngine singletons.
let ready = false;
const server = await createServer({
  mode: 'e2e',
  cacheDir: 'node_modules/.vite-rc505-e2e',
  plugins: [{
    name: 'rc505-e2e-readiness',
    configureServer(vite) {
      vite.middlewares.use('/__rc505_ready', (_request, response) => {
        response.writeHead(ready ? 200 : 503).end();
      });
    },
  }],
  server: { host: '127.0.0.1', port: 4174, strictPort: true, watch: null, hmr: false },
});
// Resolve the shared static module graph once within the existing web-server
// startup budget. Otherwise every first navigation competes for the same
// cold transforms, leaving little of the test budget for audio assertions.
await server.listen();
await server.transformRequest('/src/main.ts');
await server.waitForRequestsIdle();
ready = true;
server.printUrls();
