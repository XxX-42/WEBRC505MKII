import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const origin = process.env.FX_TEST_ORIGIN ?? 'http://127.0.0.1:4187';
const output = process.argv[2];
if (!output) throw new Error('Pass an output JSON filename');
const fixtures = [
  { type: 'BEAT SHIFT', algorithm: 'beat-shift', key: 'official_shift', endpoints: [-1000, -1], common: { official_type: 0 } },
  { type: 'VINYL FLICK', algorithm: 'vinyl-flick', key: 'official_flick', endpoints: [50, 100], common: { 'return-time': .05, brake: 0 } },
];
const browser = await chromium.launch();
const results = [];
try {
  const page = await browser.newPage();
  await page.goto(origin);
  for (const fixture of fixtures) {
    try {
      const metrics = await page.evaluate(async fixture => {
        const [{ TrackAudio }, { Track }, { Transport }, { translateBrowserOfficialSourceParameters }] = await Promise.all([
          import('/src/audio/TrackAudio.ts'), import('/src/core/types.ts'), import('/src/core/Transport.ts'),
          import('/src/audio/fx/dsp/OfficialBrowserSourceParameters.ts'),
        ]);
        const rate = 48_000;
        const length = rate * 2;
        async function run(value) {
          const context = new OfflineAudioContext(2, length, rate);
          const bus = context.createGain();
          bus.connect(context.destination);
          const audioEngine = { context, trackMixNode: bus, roundTripLatency: 0, tracks: [], checkAndResetMaster() {} };
          const transport = Transport.getInstance();
          transport.setBpm(120);
          const tracks = Array.from({ length: 5 }, (_, index) => new TrackAudio(audioEngine, new Track(index + 1), index, null, null));
          const track = tracks[0];
          audioEngine.tracks.push(...tracks);
          try {
            const buffer = context.createBuffer(2, length, rate);
            for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
              const pcm = buffer.getChannelData(channel);
              for (let i = 0; i < length; i++) {
                const quarter = Math.floor(i / (rate / 2));
                pcm[i] = (.08 + quarter * .045) * Math.sin(2 * Math.PI * (170 + quarter * 107 + channel * 20) * i / rate);
              }
            }
            const imported = TrackAudio.restoreProjectBuffersAtomically(tracks, [buffer, null, null, null, null]);
            if (!imported.ok) throw new Error(imported.reason);
            const params = translateBrowserOfficialSourceParameters(fixture.algorithm, { ...fixture.common, [fixture.key]: value });
            if (!track.configureLoopTransportFx(0, fixture.type, params)) throw new Error('Source change rejected');
            await track.play();
            if (!track.loopTransportActive) throw new Error(track.loopTransportUnavailableReason || 'Track fallback is active');
            return await context.startRendering();
          } finally {
            if (context.state === 'closed') tracks.forEach(item => item.dispose());
            else tracks.forEach(item => item.stop());
            transport.stop();
          }
        }
        const a = await run(fixture.endpoints[0]), b = await run(fixture.endpoints[1]), c = await run(fixture.endpoints[0]);
        let delta = 0, repeat = 0, energy = 0;
        const offset = 4096;
        for (let ch = 0; ch < 2; ch++) {
          const low = a.getChannelData(ch), high = b.getChannelData(ch), control = c.getChannelData(ch);
          for (let i = offset; i < length; i++) {
            delta += (high[i] - low[i]) ** 2;
            repeat += (low[i] - control[i]) ** 2;
            energy += high[i] ** 2 + low[i] ** 2;
          }
        }
        const n = (length - offset) * 2;
        return { deltaRms: Math.sqrt(delta / n), repeatRms: Math.sqrt(repeat / n), signalRms: Math.sqrt(energy / (2 * n)) };
      }, fixture);
      const pass = metrics.signalRms > 1e-5 && metrics.deltaRms > Math.max(1e-5, 4 * metrics.repeatRms);
      results.push({ effect: fixture.type, key: fixture.key, endpoints: fixture.endpoints, metrics, pass });
      console.log(fixture.type, pass ? 'PCM_CHANGED' : 'NO_WITNESS', metrics);
    } catch (error) {
      results.push({ effect: fixture.type, key: fixture.key, metrics: null, pass: false, error: String(error) });
      console.log(fixture.type, String(error));
    }
  }
} finally {
  await browser.close();
  writeFileSync(output, JSON.stringify({ backend: 'Browser TrackAudio with OfflineAudioContext', results }, null, 2) + '\n');
}
