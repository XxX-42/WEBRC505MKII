"""Device-free HTTP regression for Native desk routes."""
import os
import socket
import subprocess
import sys
import time

with socket.socket() as probe:
    probe.bind(('127.0.0.1', 0))
    os.environ['WEBRC_NATIVE_BRIDGE_PORT'] = str(probe.getsockname()[1])
from native_bridge_http_simulation_test import request, require


def run(host):
    def post(path, data, expected=200):
        code, value = request(path, 'POST', data)
        require(code == expected, (code, path, str(value)[:400]))
        return value

    def apply(routes, expected=200):
        return post('/v1/audio/routes', {'audioRoutes': routes}, expected)

    def levels(live):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            code, status = request('/v1/status')
            rows = status['audioRouteStatus']
            if code == 200 and len(rows) == 2 and all((p['level'] > .001) == live for p in rows):
                return status
            time.sleep(.025)
        raise AssertionError(rows)

    proc = subprocess.Popen([host], stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError('Simulation host exited early.')
            try:
                if request('/health')[0] == 200:
                    break
            except OSError:
                time.sleep(.05)
        config = dict(backend='WASAPI', inputDeviceId='WASAPI:1', outputDeviceId='WASAPI:1',
                      sampleRate=48000, bufferFrames=128, monitoringEnabled=True)
        mic = dict(portId='desk-mic', direction='input', backend='WASAPI', deviceId='WASAPI:1',
                   channel=2, channelCount=1, connected=True, tracks=[1, 3])
        phones = dict(mic, portId='desk-phones', direction='output', channel=1, channelCount=2, side='right', gain=.5)
        status = post('/v1/config/apply', dict(config, audioRoutes=[mic, phones]))
        require(status['audioRoutes'][0]['tracks'] == [1, 3], status['audioRoutes'])
        post('/v1/engine/start', {})
        status = levels(True)
        require(all(p['online'] for p in status['audioRouteStatus']), status['audioRouteStatus'])
        for bad in (dict(mic, tracks=[0]), dict(mic, channel=1.1), dict(mic, side='invalid')):
            apply([bad], 400)
        apply([mic, mic], 409)
        apply([dict(mic, gain=9)], 409)
        levels(True)
        apply([dict(mic, connected=False), phones])
        status = levels(False)
        require(not status['audioRouteStatus'][0]['online'], status['audioRouteStatus'])
        apply([mic, phones])
        levels(True)
        # Distinct callback clocks, in both directions.
        apply([dict(mic, backend='ASIO', deviceId='ASIO:1'), phones])
        levels(True)
        apply([mic, dict(phones, backend='ASIO', deviceId='ASIO:1')])
        levels(True)
        status = apply([dict(mic, channel=99), phones])
        require(status['audioRouteStatus'][0]['error'] and status['audioRouteStatus'][1]['online'],
                status['audioRouteStatus'])
        failed = dict(mic, deviceId='WASAPI:999')
        status = apply([failed, phones])
        require(not status['audioRouteStatus'][0]['online'] and status['audioRouteStatus'][1]['online'], status['audioRouteStatus'])
        status = apply([failed, dict(phones, deviceId='WASAPI:999')])
        require(status['engineRunning'] and all(not p['online'] and p['error'] for p in status['audioRouteStatus']),
                status['audioRouteStatus'])
        levels(False)
        apply([mic, phones])
        levels(True)
        status = apply([])
        require(status['engineRunning'] and status['audioRoutes'] == [], 'Disconnected route graph')
        status = apply(None)
        require(status['engineRunning'] and status['audioRoutes'] is None, 'Legacy stream restore')
        # Two identical fake microphones routed to different track groups. A
        # hard pan must reach only the selected input and output submixes.
        mic2 = dict(mic, portId='desk-mic-2', channel=1, tracks=[2], thru=False)
        left = dict(phones, portId='desk-left', side='left', tracks=[1], rhythm=False, gain=1)
        right = dict(left, portId='desk-right', side='right')
        def stereo(left_live, right_live):
            time.sleep(.06)
            for _ in range(80):
                rows = request('/v1/status')[1]['audioRouteStatus']
                l, r = rows[2]['level'], rows[3]['level']
                if (.085 < l < .12 if left_live else l < .001) and (.085 < r < .12 if right_live else r < .001):
                    return
                time.sleep(.01)
            raise AssertionError((left_live, right_live, l, r))
        def pan(path, position, bypass=False):
            post('/v1/native-fx/catalog-slot', dict(path=path, slot='A', effectId='manual_pan',
                parameters={'position': position}, replaceParameters=True, bypassed=bypass))
        apply([mic, mic2, left, right])
        stereo(True, True)
        pan('input', -100)
        stereo(True, False)
        post('/v1/transport/record?trackId=1', {})
        time.sleep(.2)
        post('/v1/transport/stop?trackId=1', {})
        time.sleep(.08)
        pan('input', -100, True)
        stereo(True, True)
        apply([mic, mic2, dict(left, thru=False), dict(right, thru=False)])
        stereo(False, False)
        post('/v1/transport/play?trackId=1', {})
        stereo(True, False)
        pan('track', 100)
        stereo(False, False)
        pan('track', 100, True)
        stereo(True, False)
        # Moving a track between output groups must not restart the looper.
        apply([mic, mic2, dict(left, thru=False, tracks=[2]), dict(right, thru=False)])
        stereo(False, False)
        apply([mic, mic2, dict(left, thru=False), dict(right, thru=False)])
        stereo(True, False)
        post('/v1/engine/stop', {})
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == '__main__':
    run(sys.argv[1])
