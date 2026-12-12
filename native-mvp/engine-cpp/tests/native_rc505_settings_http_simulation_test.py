"""RC-505 settings, callback acknowledgement and Memory on the simulation host."""
import hashlib
import os
import socket
import struct
import subprocess
import sys
import time
import urllib.error

# Use a fresh loopback port even when a production bridge is configured.
with socket.socket() as probe:
    probe.bind(('127.0.0.1', 0))
    os.environ['WEBRC_NATIVE_BRIDGE_PORT'] = str(probe.getsockname()[1])

from native_bridge_http_simulation_test import build_project_archive, request, require
from native_memory_http_simulation_test import envelope
from native_pan_http_simulation_test import commit, prepare, wait_for

SETTINGS = '/v1/rc505-settings'
GATE = '/v1/test/simulation/callback-gate'


def post(path, body, headers=None):
    code, result = request(path, 'POST', body, headers)
    require(code == 200 and result['ok'], (path, code, result.get('error')))
    return result


def exercise_direct_transport(defaults):
    # Keep Rhythm disabled. LOOP SYNC must also work with the internal clock.
    values = defaults.copy()
    values[14] = 1
    revision = post(SETTINGS, {'values': values})['rc505SettingsAcceptedRevision']
    wait_for(lambda s: s['rc505SettingsAppliedRevision'] == revision)
    for mode in ('MEASURE', 'OFF'):
        configured = post('/v1/record/settings', {'quantize': mode})
        require(not configured['nativeRhythm']['enabled'] and configured['nativeRecordPlay']['quantize'] == mode,
                'quantize depended on a running Rhythm')
    for action in ('REC->DUB', 'REC->PLAY'):
        post('/v1/record/settings', {'recAction': action})
        wait_for(lambda s: s['nativeRecordPlay']['recAction'] == action)

    def track_state(expected):
        return wait_for(lambda s: s['nativeTracks'][1]['state'] == expected)

    for complete in ('finish-record', 'stop'):
        post('/v1/transport/record?trackId=2', {})
        track_state('Recording')
        require(request(SETTINGS, 'POST', {'values': defaults})[0] == 409, 'LOOP SYNC changed during REC')
        if complete == 'finish-record':
            response = post('/v1/transport/finish-record', {'trackId': 2})
            accepted = response['nativeRecordPlay']['acceptedFinishRequestRevision']
            require(track_state('Playing')['nativeRecordPlay']['finishApplied'][1] == accepted > 0,
                    'direct REC completion was not acknowledged')
            post('/v1/transport/stop?trackId=2', {})
        else:
            response = post('/v1/transport/stop?trackId=2', {})
            accepted = response['nativeRecordPlay']['acceptedStopRequestRevision']
            require(track_state('Stopped')['nativeRecordPlay']['stopCommittedRevision'][1] == accepted > 0,
                    'direct REC stop was not acknowledged')
        require(track_state('Stopped')['nativeTracks'][1]['loopLengthSamples'] > 0, 'no captured PCM')
        post('/v1/transport/play?trackId=2', {})
        track_state('Playing')
        post('/v1/transport/stop?trackId=2', {})
        track_state('Stopped')
        post('/v1/transport/clear?trackId=2', {})
        track_state('Empty')


def test_settings():
    post('/v1/config/apply', {'backend': 'WASAPI', 'inputDeviceId': 'WASAPI:1',
        'outputDeviceId': 'WASAPI:1', 'sampleRate': 48000, 'bufferFrames': 64, 'monitoringEnabled': False})
    initial = post('/v1/engine/start', {})
    defaults = initial['rc505Settings']
    require(len(defaults) == 58 and all(type(v) is int for v in defaults), defaults)
    for key in ('rc505PendingStopMode', 'rc505PendingFrame'):
        require(initial[key] == [0] * 5, (key, initial[key]))
    values = defaults.copy()
    values[10:20] = [1, 2, 1, -3, 1, 2, 1, 1, 2, 65]  # Track 2
    values[50:] = [-5, 64, 4, 1, 1, 1, 2, 17]
    headers = {'X-Native-Host-Incarnation': initial['hostIncarnationId']}
    require(post(GATE, {'paused': True})['callbackParked'], 'callback did not park')
    try:
        pending = post(SETTINGS, {'values': values}, headers)
        revision = pending['rc505SettingsAcceptedRevision']
        require(pending['rc505SettingsRequestedRevision'] == revision > initial['rc505SettingsRequestedRevision'],
                'missing settings receipt')
        require(pending['rc505SettingsAppliedRevision'] < revision and pending['rc505Settings'] == defaults,
                'unapplied settings were exposed as active')
        require(pending['nativeMemory']['loopSync'] == initial['nativeMemory']['loopSync'],
                'Memory combined two settings revisions')
    finally:
        post(GATE, {'paused': False})
    active = wait_for(lambda s: s['rc505SettingsAppliedRevision'] == revision)
    require(active['rc505Settings'] == active['nativeMemory']['rc505Settings'] == values, 'settings round trip')
    require(active['nativeMemory']['loopSync'][1] is True, 'LOOP SYNC did not follow the packed settings')

    invalid = [{}, values, {'values': None}, {'values': values, 'extra': True},
               {'values': values[:-1]}, {'values': values + [0]}]
    for index, bad in ((0, True), (0, '1'), (0, 1.5), (0, 2**32), (0, -(2**32)),
                       (1, 3), (19, 128), (50, 0), (57, 32), (57, 2**64 - 1)):
        invalid.append({'values': values[:index] + [bad] + values[index + 1:]})
    for body in invalid:
        code, failure = request(SETTINGS, 'POST', body)
        require(code == 400 and failure['ok'] is False, ('invalid setting accepted', body))
    code, _ = request(SETTINGS, 'POST', {'values': defaults}, {'X-Native-Host-Incarnation': 'stale'})
    require(code == 409, 'stale host identity accepted')
    current = request('/v1/status')[1]
    require(current['rc505SettingsRequestedRevision'] == revision and current['rc505Settings'] == values,
            'failed writes mutated settings')
    restored = post(SETTINGS, {'values': defaults})
    source = wait_for(lambda s: s['rc505SettingsAppliedRevision'] == restored['rc505SettingsAcceptedRevision'])
    require(source['rc505Settings'] == defaults, 'settings reset')

    def memory(meta, packed, sync):
        native = meta['extensions']['WEBRC']['nativeMemory']
        native.update(rc505Settings=packed, loopSync=sync, recQuantize='OFF')
        fields = meta['semantics']['fields']
        fields['record.quantize'] = {'availability': 'supported', 'value': 'OFF'}
        for key, value in zip(('fadeIn', 'fadeOut', 'loopLength', 'singleChange', 'speedChange',
                               'syncAdjust', 'allStart', 'allStop'), values[50:]):
            fields[f'play.{key}'] = {'availability': 'supported', 'value': value}
        for track, enabled in enumerate(sync, 1):
            fields[f'track.{track}.loopSync'] = {'availability': 'supported', 'value': 'ON' if enabled else 'OFF'}
            projected = dict(startMode='IMMEDIATE', stopMode='IMMEDIATE', playMode='MULTI', measure={'type': 'FREE'},
                             loopSyncSw='OFF', loopSyncMode='IMMEDIATE', tempoSyncSw='OFF', tempoSyncMode='PITCH',
                             tempoSyncSpeed='NORMAL', inputMask=defaults[track * 10 - 1])
            if track == 2:
                projected.update(startMode='FADE', stopMode='LOOP', playMode='SINGLE',
                                 measure={'type': 'NOTE', 'value': '1/4'}, loopSyncSw='ON',
                                 loopSyncMode='LOOP LENGTH', tempoSyncSw='ON', tempoSyncMode='XFADE',
                                 tempoSyncSpeed='DOUBLE', inputMask=65)
            for key, value in projected.items():
                fields[f'track.{track}.{key}'] = {'availability': 'supported', 'value': value}

    switches = [bool(values[i]) for i in range(4, 50, 10)]
    for packed, sync in ((values[:-1], switches), (values, [False] * 5)):
        code, result = prepare(source, envelope(source, mutate=lambda meta: memory(meta, packed, sync)))
        require(code == 400, ('bad Memory settings accepted', result))
    pcm = build_project_archive([{'channels': 2, 'samples': [.25, -.25, .5, -.5], 'originalTempoBpm': 113},
                                 None, None, None, None], version=2)
    length = struct.unpack_from('<I', pcm, 8)[0]

    def hashed_memory(meta):
        memory(meta, values, switches)
        meta['extensions']['WEBRC']['pcmManifestSha256'] = hashlib.sha256(pcm[12:12 + length]).hexdigest()

    body = envelope(source, mutate=hashed_memory)
    prefix = body[:12 + struct.unpack_from('<I', body, 8)[0]]
    tampered = pcm.replace(b'"originalTempoBpm":113', b'"originalTempoBpm":114')
    require(prepare(source, prefix + tampered)[0] == 400, 'modified original tempo accepted')
    require(prepare(source, prefix.replace(b'"FADE"', b'"SLOW"') + pcm)[0] == 400,
            'inconsistent semantic track field accepted')
    code, result = prepare(source, prefix + pcm)
    require(code == 202, ('valid Memory rejected', result))
    installed = commit(source, result['generation'])
    require(installed['rc505Settings'] == values and installed['nativeMemory']['loopSync'] == switches,
            'Memory did not restore RC-505 settings')
    require(request('/v1/export/track-metadata?trackId=1')[1]['originalTempoBpm'] == 113,
            'original take tempo was lost on Memory import')
    code, result = prepare(installed, envelope(installed))
    require(code == 202, ('legacy Memory rejected', result))
    legacy = commit(installed, result['generation'])
    require(legacy['rc505Settings'] == defaults, 'legacy Memory retained unrelated settings')
    def legacy_sync(meta):
        meta['extensions']['WEBRC']['nativeMemory']['loopSync'] = switches
        for track, enabled in enumerate(switches, 1):
            meta['semantics']['fields'][f'track.{track}.loopSync'] = {
                'availability': 'supported', 'value': 'ON' if enabled else 'OFF'}
    code, result = prepare(legacy, envelope(legacy, mutate=legacy_sync))
    require(code == 202, ('legacy Memory with LOOP SYNC rejected', result))
    compatible = commit(legacy, result['generation'])
    require(compatible['rc505Settings'][14:16] == [1, 1], 'legacy synchronized track lost measure alignment')
    exercise_direct_transport(defaults)


def main():
    process = subprocess.Popen([sys.argv[1]], stdout=subprocess.DEVNULL)
    try:
        for _ in range(100):
            require(process.poll() is None, 'simulation host exited')
            try:
                if request(GATE)[0] == 200:
                    break
            except urllib.error.URLError:
                time.sleep(.05)
        else:
            raise AssertionError('simulation host unavailable')
        test_settings()
        print('PASS RC-505 HTTP settings, callback acknowledgement, rejection and Memory restore')
    finally:
        process.terminate()
        process.wait(timeout=5)


if __name__ == '__main__':
    main()
