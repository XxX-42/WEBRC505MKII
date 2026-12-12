"""No hardware, private profile and port; no interaction with any running bridge."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

with socket.socket() as probe:
    probe.bind(('127.0.0.1', 0))
    os.environ['WEBRC_NATIVE_BRIDGE_PORT'] = str(probe.getsockname()[1])
from native_bridge_http_simulation_test import request, require


@contextmanager
def bridge(host, path):
    proc = subprocess.Popen([host, '--profile', str(path)], stdout=subprocess.DEVNULL)
    try:
        for _ in range(200):
            if proc.poll() is not None:
                raise RuntimeError('Simulation host exited early.')
            try:
                if request('/health')[0] == 200:
                    break
            except OSError:
                time.sleep(.05)
        yield request('/v1/status')[1]
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def post(path, body, expected=200):
    code, payload = request(path, 'POST', body)
    require(code == expected and payload['ok'] == (expected == 200), (path, code, str(payload)[:250]))
    return payload


def run(host, file):
    config = dict(backend='WASAPI', inputDeviceId='WASAPI:1', outputDeviceId='WASAPI:1',
                  sampleRate=48000, bufferFrames=128, monitoringEnabled=False)
    mic = dict(portId='mic', direction='input', backend='WASAPI', deviceId='WASAPI:1',
               channel=2, channelCount=1, connected=True, tracks=[2, 5])
    phones = dict(mic, portId='phones', direction='output', channel=1, channelCount=2, gain=.5)
    mapping = dict(portId='sim:din', type='cc', channel=1, number=1, target='master.level', mode='continuous')
    with bridge(host, file) as status:
        require(not status['engineRunning'] and status['standaloneAudio']['waitingForConfiguration'], 'first startup')
        post('/v1/engine/start', {}, 409)
        post('/v1/config/apply', config)
        require(not file.exists(), 'Unconfirmed devices must not be persisted.')
        post('/v1/engine/start', {})
        require(file.exists(), 'Missing saved profile.')
    with bridge(host, file) as status:
        require(status['engineRunning'] and not status['standaloneAudio']['waitingForConfiguration'], 'device resume')
        require(not status['monitoringEnabled'] and status['audioRoutes'] is None, 'unexpected monitoring or routes')
        post('/v1/monitoring', dict(enabled=True))
        post('/v1/audio/routes', dict(audioRoutes=[mic, phones]))
        post('/v1/midi', dict(ports=['sim:din'], bindings=[mapping], learn=True))
    with bridge(host, file) as status:
        require(status['engineRunning'] and status['monitoringEnabled'], status['standaloneAudio'])
        require(status['audioRoutes'][0]['tracks'] == [2, 5] and status['audioRoutes'][1]['gain'] == .5, 'routes')
        midi = request('/v1/midi')[1]
        require(midi['connected'] == ['sim:din'] and not midi['learn'], midi)
        post('/v1/test/simulation/desk-midi', dict(portId='sim:din', packet=0x7f01b0))
        require(request('/v1/status')[1]['mixerLevels'][1] == 200, 'MIDI not active without UI.')
    saved = json.loads(file.read_text())
    saved['audio']['audioRoutes'][1]['deviceName'] = 'Unplugged headset'
    file.write_text(json.dumps(saved))
    with bridge(host, file) as status:
        require(not status['engineRunning'] and status['standaloneAudio']['waitingForConfiguration'], 'device substitution')
        require(json.loads(file.read_text()) == saved, 'Missing device changed saved selections.')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        run(sys.argv[1], Path(directory) / 'test-profile.json')
