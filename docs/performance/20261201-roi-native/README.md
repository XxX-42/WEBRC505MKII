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

### Dedicated measurement window

The team paused concurrent builds and Chromium tests during this [second sweep](quiet-classic-matrix.json). Desktop applications remained active. The same binary again reported zero tracked allocations, but all six runs exceeded the deadline at least once.

| Classic shared FX | Transport, Pitch | P99 ms, passes 1 and 2 | P99.9 ms, passes 1 and 2 | Deadline misses, passes 1 and 2 |
| --- | --- | ---: | ---: | ---: |
| 44.1 kHz, 64 | Overdub, LIVE_POLY | 0.426, 1.317 | 0.731, 2.554 | 2, 27 |
| 48 kHz, 128 | Playback, LIVE_MONO | 1.204, 1.722 | 2.583, 6.768 | 3, 18 |
| 48 kHz, 256 | Playback, LIVE_MONO | 2.483, 2.316 | 5.166, 4.065 | 3, 2 |

### Lowest passing tested playback block

The [large-block sweep](large-classic-matrix.json) used 48 kHz, five stereo playback tracks, all shared Track FX gates on, no private FX, default Rhythm enabled, and Pitch off. Input slots were LPF, Manual Pan, Dynamics and Radio. Shared Track slots were Chorus, Reverb, Tape Echo and Stereo Enhance. All FX used their factory algorithm defaults with no parameter overrides. Each block size was measured twice for 3000 callbacks, with the second pass in the opposite order.

| Frames | Deadline ms | P99 ms, passes 1 and 2 | P99.9 ms, passes 1 and 2 | Max ms, passes 1 and 2 | Deadline misses, passes 1 and 2 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 256 | 5.333 | 1.542, 0.949 | 4.945, 1.033 | 20.207, 1.064 | 3, 0 |
| 512 | 10.667 | 3.025, 1.846 | 5.485, 3.186 | 11.485, 5.178 | 1, 0 |
| 1024 | 21.333 | 6.561, 3.103 | 11.432, 5.885 | 14.730, 11.048 | 0, 0 |

The allocation tracker reported zero across all rows. The PCM hash matched within each repeated block size. 1024 frames is the lowest passing block in this series for the specified software playback profile. The Native Load LCD displays this reference alongside live readback. The observed timing depends on current host load and settings. The callback wall timer includes scheduler interruptions.

### Final Native source retest

The [final-source receipt](final-repeat-classic.json) repeats 512 and 1024 frames with the INPUT THRU queue fix. Each pass ran 3,000 callbacks and had zero tracked allocations. Per-block PCM hashes match both passes and the previous series.

| Frames | Budget ms | P50 ms | P95 ms | P99 ms | P99.9 ms | Max ms | Deadline misses |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 512 | 10.667 | 1.126 / 1.565 | 1.896 / 2.434 | 2.140 / 3.795 | 3.275 / 6.995 | 3.541 / 11.930 | 0 / 1 |
| 1024 | 21.333 | 2.077 / 2.025 | 3.660 / 2.756 | 4.769 / 3.882 | 7.323 / 5.206 | 15.032 / 9.965 | 0 / 0 |

Physical latency, XRUNs and device endurance are **HARDWARE_BLOCKED** in this device-free harness. A read-only Windows inventory found 23 present MEDIA and AudioEndpoint devices and 10 sound adapters with OK status. No device matched the RC-505, BOSS or Roland names, and no Native host listened on port 17755. No audio device, driver, application, effect configuration or audio session was changed for the measurements.
