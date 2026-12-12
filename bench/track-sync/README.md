# Native 5-track device-free callback comparison

From the rc505-sync root, use PowerShell, Python 3, git, CMake and MSVC x64 with Ninja. The script looks for Visual Studio at D:/Applications/VisualStudio. Set V7_VS to the installation folder if needed.

```powershell
python bench/track-sync/build.py --refresh
python bench/track-sync/build.py --check
python bench/track-sync/run.py
```

The first command archives commit 3dde6092 for A and copies the working engine sources for B under this directory. It builds the same portable DSP sources plus native_audio_core.cpp and native_loop_frame_scheduler.cpp under C++17 Release with NATIVE_CALLBACK_NO_HARDWARE. Builds are serial with one Ninja job. The test RtAudio header substitutes for the driver. No stream, device, network service or MIDI port is opened. To repeat with the exact binaries, run only the last command. Optional arguments are a fresh result label, callbacks per process (default 5000), and Windows logical CPU index (default inherited scheduling).

The check prints SHA-256 over the worktree, B, and A sources. Check that the first two match. Metadata records these before and after each comparison, plus executable hashes, the harness hash and current Git HEAD. The benchmark process uses normal priority and Windows scheduling. Later runs include machine-wide CPU busy percentage from GetSystemTimes, including the benchmark itself. Run without competing builds when possible. No process is terminated or reprioritized.

For each 48 and 128 frame block at 48 kHz, each process preloads five distinct one-second stereo phrases at 120 BPM. It invokes the full static NativeAudioCore::audioCallback on a tight loop after 512 warm-up calls. All controls are published outside timing. The clock includes their application in the callback. Setup and post-callback checks stay outside the timed region. No extra FX or rhythm voices are enabled.

* steady plays all five tracks.
* pan_dub plays tracks 1–4 and overdubs track 5. PAN alternates +/-25 on all five tracks every block.
* speed adds XFADE on tracks 1–4, alternating HALF and DOUBLE every 64 blocks and injecting synthetic 122–124 BPM through setMidiTempo every eight blocks. The applied ratio is checked every block. Track 5 remains at normal speed. This workload is current-only. MIDI driver costs and physical messages are excluded.

Each comparable workload runs in ABBA order. Speed runs BB. Each condition pools both replicates, using nearest-rank percentiles on the raw callback wall times. Results retain all outliers. Deadline budgets are 1000 and 2666.667 microseconds. These wall-time exceedances include Windows preemption and do not measure physical audio dropouts. The global new/new[] tracker does not cover arbitrary malloc or all platform allocations.

Results are in results/<label> with raw nanoseconds for each process, summary.json and metadata.json. The two hashes for each comparable pair must agree, and speed must repeat exactly. Check for non-finite outputs, whole silent blocks, allocations, control rejects and queue counters independently. The initial run overlapped other activity and predates collection of CPU busy percentage.

Run python bench/track-sync/report.py to refresh comparison.md for all retained runs.
