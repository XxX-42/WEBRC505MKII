"""Desktop MIDI -> Native engine integration, simulation host only."""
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
        code, payload = request(path, 'POST', data)
        require(code == expected and payload['ok'] == (expected == 200), (code, path, str(payload)[:300]))
        return payload

    def send(packet, port='sim:din', expected=200):
        payload = post('/v1/test/simulation/desk-midi', dict(portId=port, packet=packet), expected)
        if expected == 200:
            require('error' not in payload, payload)
        return payload

    def wait_for(predicate):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            status = request('/v1/status')[1]
            if predicate(status):
                return
            time.sleep(.02)
        raise AssertionError(('callback timeout', status['nativeTracks'][0]['state'], status['mixerLevels']))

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
        ports = ['sim:din', 'sim:usb']
        status = request('/v1/midi')[1]
        require(status['ok'] and [p['id'] for p in status['inputs']] == ports, status)
        require(status['connected'] == [], status)
        cfg = dict(backend='WASAPI', inputDeviceId='WASAPI:1', outputDeviceId='WASAPI:1',
                   sampleRate=48000, bufferFrames=128, monitoringEnabled=False)
        post('/v1/config/apply', cfg)
        post('/v1/engine/start', {})
        binding = dict(portId='sim:din', type='cc', channel=1, number=64, target='track.1.rec', mode='toggle')
        config = dict(ports=ports, clockPort='sim:usb', programChange=True, bindings=[
            binding, dict(binding, target='master.level', number=1, mode='continuous'),
            dict(binding, target='inputFx.A.switch', number=2, mode='momentary'),
            dict(binding, target='inputFx.A.knob', number=3, mode='continuous'),
            dict(binding, target='track.1.stop', number=65)])
        state = post('/v1/midi', config)
        require(state['connected'] == ports, state)
        post('/v1/midi', dict(config, controlChannel=17), 400)
        send(0x7f01b0)
        wait_for(lambda s: s['mixerLevels'][1] == 200)
        post('/v1/midi', dict(config, learn=True))
        require(send(0x1001b0)['lastEvent']['value'] == 16, 'Learn did not read CC.')
        require(request('/v1/status')[1]['mixerLevels'][1] == 200, 'Learn changed live mixer.')
        post('/v1/midi', config)
        require(send(0x04c0)['memoryRequest']['slot'] == 5, 'Wrong program offset.')
        send(0x7f02b0)
        wait_for(lambda s: not s['nativeFx']['inputCatalogSlots'][0]['appliedBypassed'])
        send(0x7f03b0)
        wait_for(lambda s: s['nativeFx']['inputCatalogSlots'][0]['parameters'].get('official_cutoff') == 100)
        send(0x0002b0)
        wait_for(lambda s: s['nativeFx']['inputCatalogSlots'][0]['appliedBypassed'])
        send(0x7f40b0)
        wait_for(lambda s: s['nativeTracks'][0]['state'] == 'Recording')
        send(0x0040b0)
        time.sleep(.1)
        send(0x7f41b0)
        wait_for(lambda s: s['nativeTracks'][0]['state'] == 'Stopped')
        send(0xfa, 'sim:usb')
        wait_for(lambda s: s['nativeRhythm']['enabled'] and s['nativeTracks'][0]['state'] == 'Playing')
        send(0xfc, 'sim:usb')
        wait_for(lambda s: not s['nativeRhythm']['enabled'] and s['nativeTracks'][0]['state'] == 'Stopped')
        post('/v1/engine/stop', {})
        post('/v1/native-fx/catalog-slot', dict(path='input', slot='B', effectId='osc_voc_m',
                                               parameters={'midi-channel': 3, 'mix': 82}, bypassed=False))
        post('/v1/native-fx/catalog-slot', dict(path='track', slot='D', effectId='hrm_auto_m',
                                               parameters={'midi-channel': 3, 'mix_percent': 70}, bypassed=False))
        post('/v1/midi', dict(config, notes=True, voiceChannel=3))
        post('/v1/engine/start', {})
        gate = post('/v1/test/simulation/callback-gate', dict(paused=True))
        require(gate['callbackParked'], 'Fake callback did not pause.')
        send(0x403c90)  # filtered channel 1
        send(0x403c92)
        send(0x543c92, 'sim:usb')  # same pitch held by both controllers
        send(0x003c82)
        require(not post('/v1/midi', dict(ports=[]))['connected'], 'Detach failed')
        def queues(s):
            slots = s['nativeFx']['catalogMidi']
            return [slots['inputSlots'][1]['queuedEvents'], slots['trackSlots'][3]['queuedEvents']]
        queued = queues(request('/v1/status')[1])
        require(queued == [2, 2], ('Expected one Note On and disconnect Note Off per FX', queued))
        post('/v1/test/simulation/callback-gate', dict(paused=False))
        wait_for(lambda s: queues(s) == [0, 0])
        send(0xfa, 'sim:usb', 400)
        post('/v1/engine/stop', {})
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == '__main__':
    run(sys.argv[1])
