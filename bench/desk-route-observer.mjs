// Read-only. Observe an existing run without starting streams or writing a profile.
// node bench/desk-route-observer.mjs [seconds=1800] [port=17755]
import { setTimeout as sleep } from 'node:timers/promises';
const duration = Number(process.argv[2] ?? 1800);
const port = Number(process.argv[3] ?? 17755);
if (!Number.isInteger(duration) || duration < 1 || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Expected positive integer duration and valid TCP port');
}
const report = { seconds:0, samples:0, complete:false, simulation:null, xruns:null, routes:[],
  physicalLatency:null, reason:'No simultaneous physical reference and return capture' };
let identity, baseline, started;
try {
  for (;;) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/status', { signal:AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error('Status unavailable: ' + response.status);
    const status = await response.json();
    const active = status.audioRoutes?.filter(r => r.connected);
    if (!status.engineRunning || !active?.length) throw new Error('No active desk route');
    const signature = JSON.stringify([status.hostIncarnationId, status.sampleRate, active]);
    if (!identity) {
      identity = signature;
      started = performance.now();
      report.simulation = /SIMULATION ONLY/.test(JSON.stringify(active) + status.inputDeviceName + status.outputDeviceName);
      baseline = status.xrunsOrDropouts;
      report.routes = active.map(({portId}) => ({portId, offlineSamples:0, peak:0, maxAbsDriftPpm:0,
        underruns:null, overruns:null}));
    }
    if (identity !== signature) throw new Error('Host or route changed during observation');
    if (Number.isFinite(baseline)) {
      if (!(status.xrunsOrDropouts >= baseline)) throw new Error('Host counters reset');
      report.xruns = status.xrunsOrDropouts - baseline;
    }
    for (const record of report.routes) {
      const row = status.audioRouteStatus?.find(r => r.portId === record.portId);
      if (!row) throw new Error('Missing route telemetry: ' + record.portId);
      if (!row.online) record.offlineSamples++;
      record.peak = Math.max(record.peak, row.level ?? 0);
      if (row.driftPpm == null) record.maxAbsDriftPpm = null;
      else if (record.maxAbsDriftPpm !== null) record.maxAbsDriftPpm = Math.max(record.maxAbsDriftPpm, Math.abs(row.driftPpm));
      for (const counter of ['overruns','underruns']) {
        if (!Number.isFinite(row[counter])) continue;
        const first = 'initial' + counter[0].toUpperCase() + counter.slice(1);
        record[first] ??= row[counter];
        if (row[counter] < record[first] + (record[counter] ?? 0)) throw new Error('Route counters reset');
        record[counter] = row[counter] - record[first];
      }
    }
    report.samples++;
    report.seconds = (performance.now() - started) / 1000;
    if (report.seconds >= duration) { report.complete = true; break; }
    await sleep(Math.min(1000, Math.ceil((duration - report.seconds) * 1000)));
  }
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
}
console.log(JSON.stringify(report,null,2));
