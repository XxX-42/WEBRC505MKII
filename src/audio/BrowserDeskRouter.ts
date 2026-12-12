import type { AudioRoute, RoutingStatus } from './DeskRouting';
import { getUserMediaWithTimeout, withBrowserAudioTimeout } from './browserAudioStartup';

/** Only the wiring desk owns this graph. Ordinary single-device playback never enters it. */
export interface DeskBuses {
    mix: AudioNode;                 // render-quantum meter, after master gain
    program: AudioNode;             // tracks only, including the shared FX bank
    monitor: GainNode;
    rhythm: AudioNode;
    tracks: AudioNode[];            // post private FX, pan and fader
    processed: AudioNode;
    raw: AudioNode;
    onChange: () => void;
    singleCaptureMix?: boolean; // optional C++ transport has one raw/wet pair
    createInsert: () => { input: AudioNode; output: AudioNode; dispose(): void };
    gains: () => { main: number; master: number; monitor: number };
}

interface Capture {
    stream: MediaStream;
    source: MediaStreamAudioSourceNode;
    channels: number;
    requested: number;
    release(): void;
}
interface Sink {
    device: string;
    node: AudioNode;
    channels: number;
    release(): void;
}
interface Lane { raw: AudioNode; processed: AudioNode }
type Row = { status: RoutingStatus; meter?: AnalyserNode; gain?: GainNode };

function detach(node: AudioNode, target: AudioNode) {
    try { node.disconnect(target); } catch { /* context already detached */ }
}
function fail(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}
function gainOf(route: AudioRoute) {
    return Number.isFinite(route.gain) ? Math.max(0, Math.min(route.gain!, 2)) : 1;
}
function assigned(route: AudioRoute, i: number) {
    return !route.tracks || route.tracks.includes(i + 1);
}
function last(route: AudioRoute) { return route.channel + route.channelCount - 1; }

export class BrowserDeskRouter {
    readonly raw: GainNode;
    private readonly ctx: AudioContext;
    private readonly buses: DeskBuses;
    private readonly devices: MediaDevices;
    private readonly inputs = new Map<string, Capture>();
    private readonly outputs = new Map<string, Sink>();
    private readonly rows = new Map<string, Row>();
    private readonly samples = new Float32Array(512);
    private readonly disconnects: (() => void)[] = [];
    private readonly lanes = new Map<number, Lane>();
    private readonly sendLevels: Array<{ node: GainNode; kind: 'program'|'monitor' }> = [];
    private captureNode: AudioWorkletNode | null = null;
    private routes: AudioRoute[] = [];
    private serial = 0;
    private disposed = false;
    private primary: string | null = null;
    private boundPrimary: string | null = null;
    private muted = false;
    private checkInventory = false;
    private signature = '';
    private pendingSink: Promise<void> = Promise.resolve();
    private readonly keepAlive: GainNode;

    constructor(ctx: AudioContext, buses: DeskBuses, devices: MediaDevices = navigator.mediaDevices) {
        this.ctx = ctx;
        this.buses = buses;
        this.devices = devices;
        this.raw = ctx.createGain();
        this.raw.connect(buses.raw);
        // Keep the FX/meter renderer running while all speaker cables are out.
        this.keepAlive = ctx.createGain();
        this.keepAlive.gain.value = 0;
        this.keepAlive.connect(ctx.destination);
        buses.mix.connect(this.keepAlive);
        detach(buses.mix, ctx.destination);
        detach(buses.processed, buses.monitor);
        devices?.addEventListener?.('devicechange', this.changed);
    }

    get liveInputs() {
        return Array.from(this.inputs.entries()).filter(([id, cap]) =>
            cap.stream.getAudioTracks().some(t => t.readyState === 'live')
            && this.routes.some(r => r.direction === 'input' && r.deviceId === id && this.rows.get(r.portId)?.status.online)
        ).map(([, cap]) => cap);
    }
    get currentInput() { return this.liveInputs[0]; }
    setInputMute(muted: boolean) {
        this.muted = muted;
        for (const capture of this.inputs.values()) {
            for (const track of capture.stream.getAudioTracks()) track.enabled = !muted;
        }
    }

    status(): RoutingStatus[] {
        return Array.from(this.rows.values(), ({ meter, status }) => {
            if (!meter || !status.online) return { ...status };
            meter.getFloatTimeDomainData(this.samples);
            let level = 0;
            for (const v of this.samples) level = Math.max(level, Math.abs(v));
            return { ...status, level };
        });
    }

    /** Worklet inputs 0–7 belong to the existing recorder. 8–17 are optional raw/wet pairs. */
    setCapture(node: AudioWorkletNode | null) {
        if (this.captureNode) for (const [i, lane] of this.lanes) {
            // Many tracks share one bus, also tapped at 0/1. Remove just the routed edge.
            try { lane.raw.disconnect(this.captureNode, 0, 8 + i * 2); } catch { /* old node */ }
            try { lane.processed.disconnect(this.captureNode, 0, 9 + i * 2); } catch { /* old node */ }
        }
        this.captureNode = node;
        if (node) for (const [i, lane] of this.lanes) {
            lane.raw.connect(node, 0, 8 + i * 2);
            lane.processed.connect(node, 0, 9 + i * 2);
        }
    }

    processedForTrack(i: number) { return this.lanes.get(i)?.processed ?? this.buses.processed; }

    refreshLevels() {
        const { main, master, monitor } = this.buses.gains();
        for (const { node, kind } of this.sendLevels) {
            node.gain.setTargetAtTime((kind === 'program' ? main : monitor) * master, this.ctx.currentTime, .005);
        }
    }

    private readonly changed = () => {
        if (this.disposed) return;
        this.checkInventory = true;
        void this.apply(this.routes, true).catch(() => { /* errors are reported per port */ });
    };

    private async openInput(device: string, requested: number): Promise<Capture> {
        const stream = await getUserMediaWithTimeout(this.devices, { audio: {
            deviceId: { exact: device }, channelCount: { ideal: requested },
            echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        } });
        try {
            const [track] = stream.getAudioTracks();
            if (!track || track.readyState !== 'live') throw new Error('input-offline');
            const actual = track.getSettings();
            if (actual.deviceId && actual.deviceId !== device && device !== 'default' && device !== 'communications')
                throw new Error('device-mismatch');
            track.enabled = !this.muted;
            const channels = actual.channelCount ?? 1;
            const source = this.ctx.createMediaStreamSource(stream);
            const ended = () => {
                if (this.inputs.get(device)?.stream !== stream) return;
                source.disconnect();
                this.inputs.delete(device);
                for (const route of this.routes) if (route.deviceId === device && route.direction === 'input') {
                    const row = this.rows.get(route.portId);
                    if (row) row.status = { portId: route.portId, online: false, error: 'input-offline' };
                }
                this.signature = '';
                this.buses.onChange();
            };
            track.addEventListener('ended', ended, { once: true });
            return { stream, source, channels, requested, release: () => {
                track.removeEventListener('ended', ended);
                source.disconnect();
                for (const t of stream.getTracks()) t.stop();
            } };
        } catch (error) {
            for (const t of stream.getTracks()) t.stop();
            throw error;
        }
    }

    /** Media elements stop at a stereo pair. For an additional multichannel device use
     * its own rendering clock. Bridge pairs separately so the browser cannot downmix
     * channels 3+ to stereo in a MediaStream destination. */
    private async openChannelBank(device: string, requested: number, revision: number): Promise<Sink> {
        const secondary = new AudioContext({sampleRate:this.ctx.sampleRate, latencyHint:'interactive'});
        const streams: MediaStream[] = [];
        const banks: AudioNode[] = [];
        const release = () => {
            for (const bank of banks) bank.disconnect();
            for (const stream of streams) for (const track of stream.getTracks()) track.stop();
            void secondary.close().catch(() => {});
        };
        try {
            const select = (secondary as AudioContext & { setSinkId?: (id:string) => Promise<void> }).setSinkId;
            if (!select) throw new Error('output-selection-unavailable');
            await withBrowserAudioTimeout(() => select.call(secondary, device), 'Output device selection', 5000);
            if (this.serial !== revision) throw new Error('superseded');
            const channels = Math.min(requested, secondary.destination.maxChannelCount || 2);
            secondary.destination.channelCount = channels;
            const split = this.ctx.createChannelSplitter(channels);
            const merge = secondary.createChannelMerger(channels);
            merge.connect(secondary.destination);
            banks.push(split, merge);
            for (let i = 0; i < channels; i += 2) {
                const send = this.ctx.createChannelMerger(2);
                const bridge = this.ctx.createMediaStreamDestination();
                streams.push(bridge.stream);
                const receive = secondary.createChannelSplitter(2);
                const source = secondary.createMediaStreamSource(bridge.stream);
                banks.push(send, bridge, receive, source);
                for (let j = 0; j < 2 && i + j < channels; j++) {
                    split.connect(send, i + j, j);
                    receive.connect(merge, j, i + j);
                }
                send.connect(bridge);
                source.connect(receive);
            }
            await withBrowserAudioTimeout(() => secondary.resume(), 'Output device playback', 5000);
            return {device, node:split, channels, release};
        } catch (error) { release(); throw error; }
    }

    private async openSink(device: string, primary: boolean, requested: number, revision: number): Promise<Sink> {
        const ctx = this.ctx;
        if (primary && ('setSinkId' in ctx || device === 'default')) {
            const setSink = (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
            // Rebind the rendering device serially, including stale permission completions.
            const pending = this.pendingSink.then(async () => {
                if (revision !== this.serial) throw new Error('superseded');
                this.boundPrimary = null;
                if (setSink) await setSink.call(ctx, device);
                this.boundPrimary = device;
            });
            this.pendingSink = pending.catch(() => {});
            await pending;
            const destination = ctx.destination;
            const channels = Math.min(destination.maxChannelCount || 2, Math.max(2, requested));
            if (destination.channelCount !== channels) destination.channelCount = channels;
            return { node: destination, channels: destination.channelCount, device, release: () => {} };
        }

        if (requested > 2) return this.openChannelBank(device, requested, revision);
        // Additional stereo sinks get independent players; all DSP stays in the same graph.
        const player = new Audio();
        if (!player.setSinkId) throw new Error('output-selection-unavailable');
        const output = ctx.createMediaStreamDestination();
        const release = () => {
            player.pause(); player.srcObject = null;
            for (const t of output.stream.getTracks()) t.stop();
        };
        try {
            await withBrowserAudioTimeout(() => player.setSinkId(device), 'Output device selection', 5000);
            if (revision !== this.serial) throw new Error('superseded');
            player.srcObject = output.stream;
            await withBrowserAudioTimeout(() => player.play(), 'Output device playback', 5000);
            return { node: output, channels: 2, device, release };
        } catch (error) { release(); throw error; }
    }

    async apply(routes: AudioRoute[], refresh = false) {
        if (this.disposed) return;
        const revision = ++this.serial;
        refresh ||= this.checkInventory;
        const previous = this.routes;
        this.routes = routes;
        const shape = JSON.stringify(routes.map(r => ({ ...r, gain: undefined })));
        const gainUpdate = routes.some((r,i) => r.gain !== previous[i]?.gain);
        if (!refresh && this.signature === shape && (gainUpdate || !Array.from(this.rows.values()).some(r => r.status.error))) {
            for (const r of routes) this.rows.get(r.portId)?.gain?.gain.setTargetAtTime(gainOf(r), this.ctx.currentTime, .005);
            return;
        }
        this.signature = '';
        const rows = new Map<string, Row>();
        const needs = { input: new Map<string, number>(), output: new Map<string, number>() };
        for (const r of routes) {
            const status: RoutingStatus = { portId: r.portId, online: false };
            rows.set(r.portId, { status });
            if (!r.connected) continue;
            if (!r.deviceId || r.backend) { status.error = 'device-unavailable'; continue; }
            if (this.buses.singleCaptureMix && r.direction === 'input' && r.tracks &&
                !this.buses.tracks.every((_, i) => assigned(r, i))) {
                status.error = 'wasm-split-input-unavailable'; continue;
            }
            if (!Number.isInteger(r.channel) || r.channel < 1 || last(r) > 32 || ![1,2].includes(r.channelCount)) {
                status.error = 'channel-unavailable'; continue;
            }
            const map = needs[r.direction];
            map.set(r.deviceId, Math.max(map.get(r.deviceId) ?? 0, last(r)));
        }
        // Immediately unpatch leads, even while permission for another device is pending.
        for (const [port, row] of this.rows) {
            if (!routes.some(r => r.portId === port && r.connected) && row.gain) this.mute(row.gain);
        }
        const errors = new Map<string, string>();
        let inventory: MediaDeviceInfo[] | null = null;
        if (refresh && this.devices.enumerateDevices) {
            try { inventory = await this.devices.enumerateDevices(); } catch { /* retain authorised devices */ }
        }
        if (this.serial !== revision) return;
        const missing = (id: string, kind: MediaDeviceKind) => inventory && !inventory.some(d => d.deviceId === id && d.kind === kind);
        const pendingInputs = new Map<string, Capture>();
        const pendingSinks = new Map<string, Sink>();
        const tasks: Promise<void>[] = [];
        for (const [id, count] of needs.input) {
            if (missing(id, 'audioinput')) { errors.set('input:' + id, 'input-offline'); continue; }
            const existing = this.inputs.get(id);
            if (existing && existing.requested >= count && existing.stream.getAudioTracks()[0]?.readyState === 'live') {
                pendingInputs.set(id, existing);
                continue;
            }
            tasks.push(this.openInput(id, count).then(input => { pendingInputs.set(id, input); },
                e => { errors.set('input:' + id, fail(e)); }));
        }
        // Prefer a multichannel interface for the primary clock to avoid extra bridges.
        const available = Array.from(needs.output.keys()).filter(id => !missing(id, 'audiooutput'));
        const preferred = this.primary && available.includes(this.primary) ? this.primary : available[0];
        const primary = (preferred && needs.output.get(preferred)! > 2 ? preferred
            : available.find(id => needs.output.get(id)! > 2)) ?? preferred ?? null;
        for (const [id, count] of needs.output) {
            if (missing(id, 'audiooutput')) { errors.set('output:' + id, 'output-offline'); continue; }
            const existing = this.outputs.get(id);
            const atLimit = existing?.node === this.ctx.destination &&
                existing.channels === this.ctx.destination.maxChannelCount;
            if (existing && (id === this.primary) === (id === primary) && (existing.channels >= count || atLimit)
                && (existing.node !== this.ctx.destination || this.boundPrimary === id)) {
                pendingSinks.set(id, existing);
                continue;
            }
            if (id === primary && this.primary !== id) {
                this.boundPrimary = null;
                for (const { node } of this.outputs.values()) if (node === this.ctx.destination) {
                    // Silence only the previous hardware destination while changing sink.
                    for (const row of this.rows.values()) if (row.gain && row.status.online && !routes.some(r =>
                        r.portId === row.status.portId && r.direction === 'input')) this.mute(row.gain);
                }
            }
            tasks.push(this.openSink(id, id === primary, count, revision).then(sink => { pendingSinks.set(id, sink); },
                e => { errors.set('output:' + id, fail(e)); }));
        }
        await Promise.all(tasks);
        if (this.serial !== revision) {
            for (const [id, cap] of pendingInputs) if (this.inputs.get(id) !== cap) cap.release();
            for (const [id, sink] of pendingSinks) if (this.outputs.get(id) !== sink) sink.release();
            return;
        }
        this.clearEdges();
        for (const [id, cap] of this.inputs) if (pendingInputs.get(id) !== cap) cap.release();
        for (const [id, sink] of this.outputs) if (pendingSinks.get(id) !== sink) sink.release();
        this.inputs.clear(); this.outputs.clear();
        for (const [id, cap] of pendingInputs) {
            if (!cap.stream.getAudioTracks().some(t => t.readyState === 'live')) {
                cap.release();
                errors.set('input:' + id, 'input-offline');
            } else {
                for (const t of cap.stream.getAudioTracks()) t.enabled = !this.muted;
                this.inputs.set(id, cap);
            }
        }
        for (const [id, sink] of pendingSinks) this.outputs.set(id, sink);
        this.primary = primary;
        this.rows.clear();
        const active: Array<{ route: AudioRoute; node: GainNode }> = [];
        const mergers = new Map<Sink, ChannelMergerNode>();
        for (const r of routes) {
            const row = rows.get(r.portId)!;
            this.rows.set(r.portId, row);
            if (!r.connected || row.status.error) continue;
            try {
                const error = errors.get(r.direction + ':' + r.deviceId);
                if (error) throw new Error(error);
                const endpoint = (r.direction === 'input' ? this.inputs : this.outputs).get(r.deviceId);
                if (!endpoint || last(r) > endpoint.channels) throw new Error('channel-unavailable');
                const gain = this.ctx.createGain();
                gain.gain.value = gainOf(r);
                const meter = this.ctx.createAnalyser();
                meter.fftSize = this.samples.length;
                this.link(gain, meter);
                if (r.direction === 'input') {
                    const capture = this.inputs.get(r.deviceId)!;
                    const split = this.ctx.createChannelSplitter(Math.min(32, capture.channels));
                    const pair = this.ctx.createChannelMerger(2);
                    this.link(capture.source, split);
                    if (r.side !== 'right') this.link(split, pair, r.channel - 1, 0);
                    if (r.side !== 'left') this.link(split, pair, last(r) - 1, 1);
                    this.link(pair, gain);
                    this.link(gain, this.raw);
                    active.push({ route: r, node: gain });
                } else {
                    const sink = this.outputs.get(r.deviceId)!;
                    let merger = mergers.get(sink);
                    if (!merger) {
                        merger = this.ctx.createChannelMerger(sink.channels);
                        this.link(merger, sink.node);
                        mergers.set(sink, merger);
                    }
                    this.connectOutput(r, gain);
                    if (r.channelCount === 1 && !r.side) {
                        this.link(gain, merger, 0, r.channel - 1);
                    } else {
                        const split = this.ctx.createChannelSplitter(2);
                        this.link(gain, split);
                        if (r.side !== 'right') this.link(split, merger, 0, r.channel - 1);
                        if (r.side !== 'left') this.link(split, merger, 1, last(r) - 1);
                    }
                }
                row.meter = meter; row.gain = gain;
                row.status.online = true;
            } catch (error) { row.status.error = fail(error); }
        }
        this.selectInputs(active);
        this.refreshLevels();
        this.signature = shape;
        this.checkInventory = false;
        this.buses.onChange();
    }

    private mute(node: GainNode) {
        node.gain.cancelScheduledValues(this.ctx.currentTime);
        node.gain.setValueAtTime(0, this.ctx.currentTime);
    }

    private link(from: AudioNode, to: AudioNode, output = 0, input = 0) {
        from.connect(to, output, input);
        this.disconnects.push(() => detach(from, to));
    }

    private connectOutput(route: AudioRoute, gain: GainNode) {
        const { tracks, mix, program, rhythm, monitor } = this.buses;
        const all = tracks.every((_, i) => assigned(route, i));
        if (all && route.rhythm !== false && route.thru !== false) {
            this.link(mix, gain);
            return;
        }
        const stems = this.ctx.createGain();
        if (all) this.link(program, stems);
        else tracks.forEach((track, i) => { if (assigned(route, i)) this.link(track, stems); });
        if (route.rhythm !== false) this.link(rhythm, stems);
        this.link(stems, gain);
        this.sendLevels.push({ node: stems, kind: 'program' });
        if (route.thru !== false) {
            const through = this.ctx.createGain();
            this.link(monitor, through); this.link(through, gain);
            this.sendLevels.push({ node: through, kind: 'monitor' });
        }
    }

    private selectInputs(active: Array<{ route: AudioRoute; node: GainNode }>) {
        const groups = new Map<string, Lane>();
        const select = (filter: (r: AudioRoute) => boolean): Lane => {
            const selected = active.filter(x => filter(x.route));
            if (selected.length === active.length) return { raw: this.raw, processed: this.buses.processed };
            const key = JSON.stringify(selected.map(x => x.route.portId));
            const existing = groups.get(key);
            if (existing) return existing;
            const raw = this.ctx.createGain();
            let processed: AudioNode = raw;
            if (!selected.length) {
                raw.gain.value = 0;
                this.link(this.raw, raw);
            } else {
                for (const item of selected) this.link(item.node, raw);
                const fx = this.buses.createInsert();
                this.link(raw, fx.input);
                processed = fx.output;
                this.disconnects.push(() => fx.dispose());
            }
            const lane = { raw, processed };
            groups.set(key, lane);
            return lane;
        };
        this.link(select(r => r.thru !== false).processed, this.buses.monitor);
        for (let i = 0; i < 5; i++) {
            const lane = select(r => assigned(r, i));
            this.lanes.set(i, lane);
        }
        this.setCapture(this.captureNode);
    }

    private clearEdges() {
        const node = this.captureNode;
        this.setCapture(null);
        this.captureNode = node;
        this.lanes.clear();
        this.sendLevels.length = 0;
        for (const disconnect of this.disconnects.splice(0)) disconnect();
    }

    async dispose() {
        this.disposed = true;
        this.serial++;
        this.devices?.removeEventListener?.('devicechange', this.changed);
        this.clearEdges();
        for (const cap of this.inputs.values()) cap.release();
        for (const sink of this.outputs.values()) sink.release();
        this.inputs.clear(); this.outputs.clear();
        this.raw.disconnect();
        detach(this.buses.mix, this.keepAlive);
        this.keepAlive.disconnect();
        await this.pendingSink;
    }
}
