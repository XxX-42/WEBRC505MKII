# Native callback workload checks

[The raw receipt](repeat-matrix.json) records a fresh device-free MSVC Release build of the Native performance matrix from `bd530c5523cfb1e96607915de9540bdafd9e323e`. The Native sources are unchanged from the goal's `0da6750` audit reference. Every row measures 3000 callbacks after 1000 warmups, with five stereo tracks. The second pass reverses workload order. The receipt includes the full commands, executable hash, callback percentiles, per-run deadline misses, tracked allocations, and output PCM identity.

| Load | Rate and block | Transport, Pitch | P99 ms, passes 1 and 2 | P99.9 ms, passes 1 and 2 | Deadline misses, passes 1 and 2 |
| --- | --- | --- | ---: | ---: | ---: |
| Typical private FX and shared banks | 48 kHz, 64 | Playback, LIVE_MONO | 6.550, 1.110 | 46.624, 1.352 | 418, 4 |
| Typical private FX and shared banks | 48 kHz, 128 | Playback, LIVE_MONO | 22.570, 2.006 | 63.130, 2.885 | 433, 7 |
| Classic shared FX | 48 kHz, 64 | Playback, LIVE_MONO | 3.177, 0.727 | 82.160, 2.188 | 81, 6 |
| Classic shared FX | 44.1 kHz, 64 | Overdub, LIVE_POLY | 4.197, 0.576 | 21.936, 0.701 | 72, 0 |
| Classic eight PREAMP slots | 48 kHz, 64 | Playback, LIVE_MONO | 11.370, 3.797 | 84.113, 4.309 | 3000, 2860 |
| Classic eight ROBOT slots | 48 kHz, 64 | Playback, LIVE_POLY | 4.206, 4.008 | 7.325, 8.184 | 1464, 1090 |
| Heavy private FX and shared banks | 48 kHz, 64 | Playback, LIVE_MONO | 11.437, 33.888 | 23.449, 73.978 | 3000, 3000 |
| Heavy private FX and shared banks | 48 kHz, 128 | Playback, LIVE_MONO | 20.987, 29.935 | 43.298, 63.531 | 3000, 3000 |

All unit-of-work callbacks returned successfully with zero allocations in the harness's C++ `new` tracker. The deadline is 1.333 ms at 48 kHz/64, 2.667 ms at 48 kHz/128, and 1.451 ms at 44.1 kHz/64. Every profile exceeded its deadline in at least one pass. The host was running other applications and showed high scheduling variability. These observations justify warnings and leave the supported-load gate open.

Physical latency, XRUNs and device endurance are **HARDWARE_BLOCKED** in this device-free harness. No audio device, driver, application, effect configuration or audio session was changed for the measurements.
