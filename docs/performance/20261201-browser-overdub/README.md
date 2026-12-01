# Browser overdub under blocked main-thread recycling

The production three-slot pool owns 16,384 frames per slot. At a 512-frame flush cadence, transferring all three slots before any returned limits stalled recycling to roughly 32 ms at 48 kHz. A Chromium test at the reference source reproduced an overflow of 17,024 frames during the 100 ms test sequence. The host also showed scheduling variability during that run.

While two slots are in flight, the worklet now keeps the third locally and extends the current contiguous patch up to its existing capacity. Healthy recycling keeps the 512-frame cadence. Exact STOP, input-range changes and capacity boundaries still flush independently. Messages retain the same sequence numbers and frame-range protocol, so the main thread can validate and roll back an incomplete overdub. Stereo allocation remains fixed at 983,040 bytes for the three patch slots, plus the existing startup and loop storage.

The [Chromium receipt](receipt.json) covers a synthetic stereo MediaStream, two tracks, and the production browser audio graph. Two tracks captured and played before each overload test. During a 50 ms or 100 ms main-thread stall, both retained ordered frame ranges and committed PCM that matched sample-exact stereo replay of the observed patches. During a 500 ms stall both overflowed and returned to their exact pre-overdub PCM. A production Master-output loopback tap measured nonzero RMS in each tested 1024-frame window.

This verifies the tested software graph with virtual stereo input at a reported 44.1 kHz sample rate. It provides no physical sound-card latency or XRUN measurement.
