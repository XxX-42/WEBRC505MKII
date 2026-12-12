#!/usr/bin/env python3
"""Exercise the bridge's virtual MIDI ports only, with a private listener."""
import os
import socket
import subprocess
import sys
import time
import urllib.error

sys.dont_write_bytecode = True
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    os.environ['WEBRC_NATIVE_BRIDGE_PORT'] = str(listener.getsockname()[1])
from native_bridge_http_simulation_test import build_project_archive, request, request_project_archive, require
from native_pan_http_simulation_test import prepare, wait_for

SYNC = '/v1/midi/sync'
SIM = '/v1/test/simulation/midi'


def state():
    code, body = request(SYNC)
    require(code == 200, f'MIDI sync state unavailable: {body}')
    return body


def await_state(predicate):
    for _ in range(100):
        value = state()
        if predicate(value):
            return value
        time.sleep(.01)
    raise AssertionError(value)


def inject(messages, interval=0):
    code, result = request(SIM, 'POST', {'messages': messages, 'intervalMs': interval})
    require(code == 200 and result['accepted'] == len(messages), result)


def five_tracks(settings):
    settings.update(receive=True, send=False, startMode='rhythm')
    require(request(SYNC, 'POST', settings)[0] == 200, 'restore receive')
    inject([252])
    await_state(lambda s: not s['transportRunning'])
    lengths = [4096 + i * 127 for i in range(5)]
    archive = build_project_archive([{'channels': 1, 'samples': [.1] + [0.] * (n - 1)}
                                     for n in lengths])
    source = request('/v1/status')[1]
    code, result = prepare(source, archive)
    require(code == 202, result)
    for _ in range(100):
        code, status = request_project_archive(
            f"/v1/project/import/status?generation={result['generation']}", 'GET')
        if code == 200 and status['state'] == 'committed':
            break
        time.sleep(.01)
    else:
        raise AssertionError(status)

    def states(expected):
        current = wait_for(lambda s: [t['state'] for t in s['nativeTracks']] == expected)
        require([t['loopLengthSamples'] for t in current['nativeTracks']] == lengths,
                'transport must preserve all five loops')
        return current

    inject([250])
    await_state(lambda s: s['transportRunning'])
    states(['Stopped'] * 5)  # Rhythm only
    inject([252])
    await_state(lambda s: not s['transportRunning'])
    settings.update(startMode='all', send=True)
    require(request(SYNC, 'POST', settings)[0] == 200, 'ALL mode')
    inject([248] * 16, 25.)
    await_state(lambda s: s['clock'] == 'locked')
    states(['Stopped'] * 5)  # F8 never starts recorded material.
    inject([250])
    states(['Playing'] * 5)
    await_state(lambda s: s['clock'] == 'hold')
    states(['Playing'] * 5)
    inject([248] * 9, 25.)
    await_state(lambda s: s['clock'] == 'locked')
    states(['Playing'] * 5)
    inject([252, 252])
    stopped = states(['Stopped'] * 5)
    masks = stopped['rc505Settings'].copy()
    masks[56:58] = [0b10101, 0b10001]
    code, result = request('/v1/rc505-settings', 'POST', {'values': masks})
    require(code == 200, 'ALL participation')
    wait_for(lambda s: s['rc505SettingsAppliedRevision'] == result['rc505SettingsAcceptedRevision'])
    inject([250])
    states(['Playing', 'Stopped', 'Playing', 'Stopped', 'Playing'])
    inject([252])
    states(['Stopped', 'Stopped', 'Playing', 'Stopped', 'Stopped'])
    require(request('/v1/transport/stop?trackId=3', 'POST', {})[0] == 200, 'local stop')
    states(['Stopped'] * 5)
    require(request(SYNC, 'POST', dict(settings, send=False, receive=False))[0] == 200, 'release')


def verify():
    require(request(SIM)[0] == 200, 'virtual ports are required')
    initial = state()
    require(not initial['send'] and not initial['receive'], 'MIDI must be opt-in')
    require(initial['inputs'][0]['id'] == 'sim:in', initial)
    require(request('/v1/config/apply', 'POST', {
        'backend': 'WASAPI', 'inputDeviceId': 'WASAPI:1', 'outputDeviceId': 'WASAPI:1',
        'sampleRate': 48000, 'bufferFrames': 64, 'monitoringEnabled': False})[0] == 200, 'config')
    require(request('/v1/engine/start', 'POST', {})[0] == 200, 'start')
    settings = dict(inputId='sim:in', outputId='sim:out', receive=True, send=False, startMode='off')
    require(request(SYNC, 'POST', dict(settings, receive=1))[0] == 400, 'strict switches')
    require(request(SYNC, 'POST', dict(settings, send=True, outputId=''))[0] == 409, 'no fallback')
    require(request(SYNC, 'POST', dict(settings, send=True, outputId='sim:echo'))[0] == 409, 'feedback')
    require(request(SYNC, 'POST', settings, {'X-Native-Host-Incarnation': 'old'})[0] == 409, 'old host')
    require(request(SYNC, 'POST', dict(settings, revision=initial['revision']))[0] == 200, 'receive')
    require(request(SYNC, 'POST', dict(settings, revision=initial['revision']))[0] == 409, 'stale')
    inject([248] * 24, 25.)  # 100 BPM, 24 PPQN
    locked = await_state(lambda s: s['clock'] == 'locked' and abs(s['liveBpm'] - 100.) < 1.1)
    require(not locked['transportRunning'] and locked['pulsesOut'] == 0, locked)
    inject([250])
    ignored = await_state(lambda s: s['startsIn'] == 1)
    require(not ignored['transportRunning'], ignored)

    settings.update(startMode='rhythm', send=True)
    require(request(SYNC, 'POST', settings)[0] == 200, 'duplex')
    inject([250, 250])
    started = await_state(lambda s: s['startsOut'] == 1 and s['transportRunning'])
    # No web client connected. The host should continue sending F8 in hold.
    time.sleep(.45)
    held = state()
    require(held['clock'] == 'hold' and abs(held['liveBpm'] - 100.) < .01, held)
    require(held['transportRunning'] and held['quarterNotes'] > started['quarterNotes'], held)
    require(held['pulsesOut'] > started['pulsesOut'] + 2 and held['startsOut'] == 1, held)
    # The simulation's callback is OS scheduled. Report observed timing separately
    # from the deterministic scheduler test, without asserting hardware latency.
    clocks = []
    for event in request(SIM)[1]['messages']:
        if event['byte'] == 250:
            clocks.clear()
        if event['byte'] == 248:
            clocks.append(event['timeMs'])
    intervals = [b - a for a, b in zip(clocks, clocks[1:])]
    phase = sorted(abs(t - clocks[0] - i * 25.) for i, t in enumerate(clocks))
    require(intervals and min(intervals) > 0, clocks)
    print(f"Virtual 100 BPM, {len(clocks)} F8, intervals min/mean/max ms "
          f"{min(intervals):.3f}/{sum(intervals)/len(intervals):.3f}/{max(intervals):.3f}, "
          f"absolute phase error p50/p99/max ms {phase[len(phase)//2]:.3f}/"
          f"{phase[len(phase)*99//100]:.3f}/{phase[-1]:.3f}, "
          f"skips {held['skippedPulses']}, duplicate inputs {held['duplicatePulses']}")
    inject([248] * 9, 25.)
    recovered = await_state(lambda s: s['clock'] == 'locked')
    require(recovered['startsOut'] == 1 and recovered['quarterNotes'] >= held['quarterNotes'], recovered)
    inject([252, 252])
    stopped = await_state(lambda s: s['stopsOut'] == 1 and not s['transportRunning'])
    require(stopped['audioRunning'] and stopped['stopsIn'] == 2, stopped)
    inject([250])
    await_state(lambda s: s['startsOut'] == 2)
    settings.update(send=False)
    require(request(SYNC, 'POST', settings)[0] == 200, 'disable send')
    after = state()
    time.sleep(.1)
    require(after['stopsOut'] == 2 and state()['pulsesOut'] == after['pulsesOut'], after)
    require(after['receiving'] and after['transportRunning'], after)
    sent = request(SIM)[1]['messages']
    require([m['byte'] for m in sent if m['byte'] != 248] == [250, 252, 250, 252], sent)
    require(sent[-1]['byte'] == 252, 'disable must leave no scheduled clocks')
    settings.update(receive=False, send=True)
    require(request(SYNC, 'POST', settings)[0] == 200, 'send only')
    await_state(lambda s: s['startsOut'] == 3 and s['clock'] == 'off' and not s['receiving'])
    require(request(SIM, 'POST', {'messages': [252], 'intervalMs': 0})[0] == 409, 'disabled input')
    settings.update(outputId='sim:echo')
    require(request(SYNC, 'POST', settings)[0] == 200, 'switch output while running')
    switched = await_state(lambda s: s['startsOut'] == 4 and s['stopsOut'] == 3)
    require(switched['outputId'] == 'sim:echo', switched)
    settings.update(outputId='sim:out')
    require(request(SYNC, 'POST', dict(settings, send=False))[0] == 200, 'disable')
    five_tracks(settings)
    require(request('/v1/engine/stop', 'POST', {})[0] == 200, 'stop')


def main():
    process = subprocess.Popen([sys.argv[1]], stdout=subprocess.DEVNULL,
                               env=dict(os.environ, WEBRC_SIMULATION_PACE_CLOCK='1'))
    try:
        for _ in range(100):
            require(process.poll() is None, 'simulation host exited')
            try:
                if request('/health')[0] == 200:
                    break
            except (ConnectionError, TimeoutError, urllib.error.URLError):
                time.sleep(.05)
        verify()
    finally:
        process.terminate()
        process.wait(timeout=10)


if __name__ == '__main__':
    main()
