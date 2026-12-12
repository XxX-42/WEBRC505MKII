# Browser C++ WASM deployment

The browser target is built from the same C++ LooperCore, effect catalog and
rhythm sources used by the Windows engine. The AudioWorklet passes stereo
blocks through WebAssembly memory. The browser keeps ownership of microphone
permissions and the selected Web Audio output.

## Build in this checkout

Install Emscripten 4.0.23 into .tools/emsdk, then run from this directory:

    npm ci
    pwsh -File scripts/build-browser-wasm.ps1 -BuildPreview
    node scripts/test-browser-wasm-engine.mjs
    node scripts/test-browser-rc505-transport.mjs
    node scripts/test-browser-wasm-pitch.mjs
    pwsh -File scripts/start-browser-wasm-preview.ps1
    node scripts/test-browser-wasm-panel.mjs
    node scripts/test-browser-wasm-worklet.mjs
    node scripts/test-browser-wasm-transport.mjs
    node scripts/test-browser-wasm-master.mjs
    node scripts/test-browser-wasm-project.mjs
    node scripts/test-browser-wasm-quantize.mjs

build-browser-wasm.ps1 -SdkRoot accepts a separately extracted copy of the
pinned SDK. Supply -Ninja when Ninja is installed outside PATH.
The preview uses port 5192. The -BuildPreview build selects WASM for Browser
DSP and transport by default. The URL flags dsp=legacy and transport=legacy
independently select the existing providers for comparison.

For ordinary Vite builds the shared engine is selected when all four generated
assets (rack.mjs, rack.wasm, pitch.wasm and dsp.wasm) exist in public/worklets.
Build these together before starting Vite. A source-only checkout falls back
to the legacy engine. Set VITE_BROWSER_WASM_DEFAULT=0 to opt out. A JS-only
run does not validate C++ track scheduling. The production smoke script
scripts/test-rc505-track-panel.mjs requires a matching dist build and
NATIVE_BRIDGE_SIMULATION_EXECUTABLE. It checks that the browser has really
loaded the C++ rack and routes Native requests to a throwaway simulation on
18819. It must never be pointed at a hardware host.

## Isolated Native preview

The 5192 deployment points Native mode at loopback port 18764. Open Native
Audio Settings to select devices, then start audio explicitly. Choices made
before startup remain staged until audio starts. Browser mode uses Web
Audio independently.

From a Visual Studio development shell, configure the real host with
`-DNATIVE_BRIDGE_LISTEN_PORT=18764 -DNATIVE_BRIDGE_UI_PORT=5192` and
build the `native_bridge_host` target. Add `-DENABLE_ASIO=ON` and point
`-DASIOSDK_DIR` at a locally installed Steinberg SDK to include ASIO.
The build uses the host-side SDK sources and copies their license alongside
the executable. The preview script accepts a matching `-NativeHostPort`.
The standard Native and E2E build endpoints are unchanged.

The deployed host uses a dedicated lifecycle thread so ASIO keeps the same
COM apartment across config, start and stop requests. Native settings edited
before startup stay staged through the stopped-host readback.

## Current integration

- The Browser WASM preview routes LPF, BPF, HPF, RADIO, DYNAMICS, DIST,
  DELAY, EQ and REVERB through the C++ effect worklet, including the output
  DSP stage.
- FLANGER, PHASER, CHORUS, TREMOLO, AUTO PAN and RING.MOD use the same
  C++ effect worklet on the Browser input, shared track and private track
  paths. Their official controls and legacy Browser controls are mapped
  separately. The Browser build retains the wider legacy control ranges
  and CHORUS center delay, voice count and feedback tone. Native's public
  catalog ranges and CHORUS defaults retain their existing values.
- PANNING DELAY, MOD DELAY and TAPE ECHO1/2 use the shared C++ catalog
  processors. Saved Tape Echo variant is installed before REPEAT RATE, whose
  valid domain depends on the variant. The EQ and DYNAMICS worklet output
  blend now runs in C++ with a sample-counted ramp. The worklet moves stereo
  frames between Web Audio and WASM.
- REVERSE DELAY, REVERSE REVERB and GATE REVERB run in the shared C++ catalog
  too. Legacy reverse segments retain their saved beat division and subscribe
  to the Browser transport BPM. The Browser gate keeps its existing damping
  control range and starts with its saved or legacy hold and release times.
- PREAMP, SUSTAINER, SLOW GEAR, LO-FI, VIBRATO, MANUAL PAN and STEREO ENHANCE
  run through the shared C++ effects. Legacy normalized pan, width and mix
  values are translated to the C++ percentage scale. The WASM LO-FI adapter
  accepts saved rates above 48 kHz and limits the effective rate to the
  current AudioContext rate. PREAMP now has the shared processor's 88-frame
  implementation latency, up from 16 frames in the legacy Browser core.
- BEAT REPEAT, BEAT SCATTER, ROLL1/2, FREEZE, PATTERN SLICER and STEP SLICER
  use the shared C++ effects. BEAT REPEAT and BEAT SCATTER remain Track FX
  only. ROLL applies its variant before the variant-specific controls.
  FREEZE restores saved legacy hold requests and captures after enough new
  samples arrive. STEP SLICER's displayed step index selects which level to
  edit and never reaches the DSP as a parameter. Slicer patterns remain the
  existing C++ clean-room model. Roland's factory patterns are unverified.
- ISOLATOR, TWIST, GRANULAR DELAY and WARP use the same C++ catalog in
  Browser and Native. The WASM ISOLATOR preserves Browser's legacy gate
  depth, band gain range and crossover defaults. Its coefficients are
  recalculated only when the crossover changes. TWIST and WARP use the
  official level in the official editor and retain the legacy mix for old
  presets. The official GRANULAR DELAY uses FEEDBACK to set grain length,
  immune to reapplication of the legacy regeneration parameter.
  WARP runs the existing experimental granular model.
- SYNTH, G2B, ELECTRIC and OSC BOT use the same C++ pitch tracking and
  synthesis as Native. ELECTRIC retains legacy CHARACTER, PITCH SNAP,
  TONE and MIX in stored patches while sending only the selected mode's
  controls during processing. OSC BOT receives Browser tempo edits on its
  existing C++ sequencer. C++ VOCODER consumes the selected playback-only
  track through a second AudioWorklet input with preallocated stereo
  blocks. The legacy carrier modes and mix are still read from old projects.
  An absent external carrier contributes silence.
- OSC VOC (M) processes MIDI, the carrier and the filterbank in C++ WASM.
  The AudioWorklet sends decoded MIDI events with absolute AudioContext
  frame timestamps. Browser keeps its single voice with last-held-note
  priority and its editable legacy band count. Native retains its
  existing polyphonic mode. A bounded Browser queue orders events by
  frame. Disconnect or an overflowed note-off can replace pending events
  with All Notes Off so a previously scheduled note does not stick.
- The connected LIVE_FX transpose voices in TRANSPOSE, PITCH BEND, OCTAVE
  and HRM MANUAL now use the
  same Signalsmith C++ adapter as Native. Browser retains its 24 ms window,
  6 ms hop, voice routing and dry-path delay. A bounded C++ event queue
  applies pitch and formant settings against the AudioContext sample clock.
  Each voice remains within the existing 1.25 MiB limit and releases its
  reservation on worklet acknowledgement. The vendor Browser path remains
  available with `dsp=legacy`.
- AUTO RIFF runs pitch tracking, phrase timing, source HOLD, mix alignment
  and Signalsmith in one shared C++ Worklet. The Browser keeps its authored
  rising-and-returning phrase and 24 ms audio path. Native keeps its own
  preset. The official proprietary PHRASE choices are still unavailable.
  Bypassing the slot uses the direct Browser graph.
- HRM AUTO (M) runs pitch detection, MIDI chord tracking, both harmony
  voices and dry alignment in one C++ AudioWorklet. The Browser configuration
  retains the 24 ms path, stereo pan and independent level controls.
  A bounded queue applies events at absolute AudioContext frames, and a MIDI
  disconnect clears held notes and future events.
- ROBOT runs pitch detection, TD-PSOLA, the Signalsmith formant path and
  alignment in one shared C++ Worklet. The Browser profile keeps the
  24 ms spectral branch and aligns it to the 29.5 ms PSOLA branch at 48 kHz.
  The fixed NOTE, legacy relative pitch, formant and mix controls remain
  available. The Roland MODE 1/2 algorithms remain unsupported.
- Streaming DSP instances start with a 1 MiB heap. Larger effects grow it
  when created. The transport rack keeps its separate loop storage budget.
- The five C++ loopers in Classic record, play, overdub, stop and clear.
  The rack receives both raw and FX-processed stereo
  input and sends five isolated stereo outputs to the current Browser mixer.
  Audio permission and device management use Web Audio APIs.
- BEAT SHIFT and VINYL FLICK run on stored-loop read heads in the shared C++
  LooperCore. Browser submits the selected per-track source settings to the
  rack and receives its playback status. Classic's shared FX bank can place
  one of these effects before any active insert. Explicit per-track source
  overrides retain priority. The post-mix slot stays dry and starts no
  duplicate JS history processor in WASM transport mode.
  Reverse and live pitch suppress the source effect while retaining its
  settings. Overdub continues to write canonical loop frames. Memory import
  and closed-context recovery stage the saved source controls before adopting
  the rack. Changes to a source FX slot within one UI turn are coalesced.
- Each track has its own C++ LIVE_MONO and LIVE_POLY playback processor.
  They process a playback scratch buffer before the private and shared
  effects. LIVE_POLY currently runs at the original loop speed. Short and
  reversed loops report a dry fallback. Changing transport on a different
  track leaves the active pitch history intact. Settings are carried to the
  detached rack during Memory replacement.
- LOOP SYNC recording uses the acknowledged Rhythm measure clock or a
  playing master loop with a verified measure grid. The C++ rack executes
  REC/PLAY start and finish on absolute AudioContext sample frames. STOP
  cancels a waiting start or stops the take immediately. A changed clock
  cancels a waiting start and finalizes a waiting finish without claiming
  grid alignment. External MIDI clock still lacks a verified sample mapping.
- With `transport=wasm`, Classic Rhythm starts the shared C++
  `NativeRhythmEngine` in a Browser AudioWorklet. It takes the selected
  pattern, kit, variation, section, swing and grid. The worklet acknowledges
  the measure clock on the first rendered beat. A stopped or replaced
  request can no longer publish an epoch for new recording commands. A
  discontinuous render clock invalidates the grid and stops Rhythm.
  The output-only metronome before START AUDIO still uses the Web Audio
  preview so it can run without microphone permission.
- Auto Rec arms from LOOP → REC and starts on the first raw input sample above
  the existing Browser SENS threshold. The recorded samples use the track's
  raw or Input FX route. STOP cancels the arm, and input rebind invalidates its
  pending command. Combining Auto Rec with a measure-quantized start is
  unavailable.
- Bounce latches the selected source mask when a take starts. It previews
  pre-FX source playback in C++ before any track writes that segment and
  adds it to the destination track's selected microphone route. It preserves
  the AudioContext frame for quantized capture. The destination cannot
  appear in its own source mask.
- Classic track faders and stereo pan run in C++ after each private FX
  chain. Another C++ stage sums the shared Track FX and bypass buses
  independently. The final C++ stage combines program, rhythm and direct
  monitoring, applies MAIN and MASTER, and feeds the original recording and
  output tap. Direct monitoring goes around MAIN.
  Constant MAIN, monitoring and MASTER gains use SIMD128 in the built
  mixer. Automation continues to read the gain values for each frame.
- The Track FX switch combines acknowledgements from the C++ recording
  input gate and playback router at the same absolute sample frame. A
  skipped clock boundary is reported. A detached Memory candidate gets its
  saved input gates before it publishes its audio.
- The Undo layer uses one-step C++ PCM history. An overdub copies each original
  stereo sample once before its first overwrite. Clear and Undo from a first
  recording retain a copy before removing the phrase. Mark SET and CLEAR own
  a separate snapshot. The two history types share the 512 MiB budget, and
  copies are bounded per render quantum. MARK BACK remains unavailable.
- Session Tools import legacy Project archives and Memory envelopes, and
  export the current project. Import prepares five stopped tracks in a
  detached rack, resamples differing source rates, then adopts the rack only
  after PCM, timing and effects have been checked. Import temporarily holds
  both racks and is limited to 300 seconds per track. Export reads bounded
  slices and aborts on concurrent transport changes.
  HQ WAV uses the same guarded PCM reader, admits the selected export with
  the existing memory budget and transfers its owned stereo snapshot to the
  existing render worker.
- The five-track rack uses the Emscripten shared-memory build. The render
  path publishes only a small descriptor and a mutation fence. After the
  AudioContext closes, Session Tools can read finalized PCM out of that
  memory and export a normal Memory envelope. The export validates all five
  track revisions. Recording, overdub, scheduled capture and interrupted PCM
  history changes remain ineligible for closed-context export.
  The file can be imported into a new Browser context. It carries committed
  PCM and settings. Live Undo/Redo and Mark snapshots are outside the
  project archive format.
- On a closed Browser context, Retry Audio stages a suspended replacement
  rack with all five tracks stopped. Finalized PCM, undo/redo snapshots,
  independent Marks, pitch, transport settings and FX carry over. The
  replacement is published only after state verification. Output resumes via
  Resume Audio Output. Input requires Connect Input. If candidate preparation
  fails, the original closed rack still supports export and another retry.
  Recovery requires finalized PCM and completed history edits.
- The standalone rack also exposes shared and per-track FX and metering in
  C++. Full effect and transport compatibility is pending.

## Local verification on Windows

- The plain 5192 Browser Classic URL selected C++ capture and playback and
  instantiated 15 mapped FX without contacting a Native host. The panel
  acknowledged named controls for all six modulation effects and loaded
  the C++ pitch voices for TRANSPOSE and PITCH BEND.
- The modulation run passed 397 scoped unit tests and six freshly built
  Native CTests. Direct WASM PCM validated FLANGER E.LEVEL, PHASER feedback
  and channel isolation, ring carrier changes, tremolo depth, stereo Auto
  Pan, and CHORUS voices and feedback tone. Chrome's offline CHORUS render
  placed the 10 ms and 20 ms impulses at frames 480 and 960 at 48 kHz,
  kept the right channel silent, and returned the input at frame zero
  under bypass.
- The connected pitch suite passed 18 Chromium cases and 70 scoped unit
  checks. Spectral assertions covered positive and negative shifts,
  modulation, stereo isolation, formant controls and direct bypass.
  Checked voice construction and exact latency from 8 to 192 kHz at five
  representative rates, bounded queue replacement beyond the 32-bit frame
  range and the 20-page heap. Native CTest measured zero allocations while
  changing pitch and formant settings and rendering with the 24 ms preset.
- Six Chromium scripts exercised the panel, worklets, transport, project
  replacement, output EQ, the three C++ mixers and sample-accurate
  quantization. The mixer probe measured representative left and right
  samples at the final output, including wet/dry switching and monitoring
  with MAIN muted. The transport
  test used exported PCM digests for Undo and Redo, and tested Mark SET and
  CLEAR, ALL transport, Auto Rec and Bounce with silent input from the panel.
- The WASM module passed direct PCM checks including exact Bounce samples,
  DIST waveshaper and gain changes, and DELAY timing and stereo isolation.
  Mixer checks cover gain/pan automation, separate wet/dry buses, monitoring
  isolation, and the capture gate's exact sample boundary. Native pipeline
  and device-free callback CTest passed 2/2.
  The WASAPI host compiled in the same checkout. The existing host processes
  owned the loopback ports during validation.
- The Rhythm migration passed 44 scoped unit tests and Native Rhythm CTest.
  Native C++ and the legacy Browser event planner agreed over 3,904 cases
  and 58,123 event records. The Browser quantization check observed audible
  C++ Rhythm PCM, no legacy Rhythm node, silence after STOP, and two
  88,200-frame takes at the Rhythm and master loop boundaries. The direct
  WASM check also covered fractional BPM and invalid render frames.
- A 128-frame master-mixer microbenchmark in Node used four ABBA rounds,
  300,000 calls per sample. The median was 0.292 µs before and 0.063 µs
  after the SIMD change. Output samples matched. These timings cover the
  WASM mixer call. Device latency and callback jitter remain unmeasured.
- On this workstation both the ASIO/WASAPI and WASAPI-only executables
  built. The isolated host runs the WASAPI-only executable. Native
  Settings in 5192 enumerated 9 inputs and 11 outputs through that host.
  The selectors remained enabled, and changing them generated only reads
  with the stream stopped. The Native endpoint and rhythm regression run
  passed 57/57. A separate Native FX, track FX gate and tempo recovery run
  passed 50/50.
  Port 5192 passed the host's browser-origin check and port 5190 was
  rejected. The original Native ASIO session remains in use on port 18762.
  The separate ASIO-enabled deployment is described below.
- The audio-engine, startup, recovery, per-track FX and Track FX gate unit
  run passed 94/94. The prior Bounce, FX and PCM history unit run passed
  169/169. The prior full Vitest run reported 3,107 passes and 17 failures
  across 248 test files. All
  reported failures were reproduced in the baseline checkout. The full
  runner did not exit after publishing the per-file results.
- The independent track pitch and HQ WAV run passed 66 scoped unit checks
  and 2 Native pitch CTests. Direct WASM PCM verified simultaneous LIVE_MONO
  and LIVE_POLY at different intervals, an unprocessed third track, reverse
  and short-loop fallback, and continuity across a sibling STOP. The 5192
  Chromium project run verified the live pitch acknowledgement, a stereo
  44.1 kHz HQ export at 0.8×, rejection of a faulty transfer, and exact PCM
  restoration across five tracks.
- The shared-memory recovery run passed 87 scoped unit cases. Its Chrome
  project test closed the context, exported all five tracks via Session Tools,
  and imported that file into a fresh C++ rack. Every stereo PCM sample,
  original-recording tempo and master timing matched. The FX settings and
  the first track's LIVE_MONO +7 were restored to the new rack. Browser transport,
  Undo/Redo, Mark SET/CLEAR, Auto Rec and Bounce passed after the memory
  change. Rhythm and master-boundary recording each produced exactly 88,200
  frames in the existing quantization fixture.
- The in-place recovery scripts on 5192 restored five playing tracks as
  stopped in a suspended context, verified exact PCM after resuming output,
  and retained active Input LPF and track pitch. The transport script rejected
  an invalid candidate before publication, retried recovery and verified
  byte-exact Redo, Mark retention and recording after reconnecting input.
- The delay migration passed 143 unit cases across seven files. The 5192
  Classic panel test acknowledged live edits on PANNING DELAY, MOD DELAY and
  both Tape Echo variants. Direct WASM rendering measured alternating stereo
  echoes, modulation of the delay tap and changes in Tape Echo repeat time
  and level. The output blend matched the expected sample ramp across
  consecutive partial blocks.
- The reverse and gated effects passed 89 scoped frontend tests and three
  rebuilt Native CTests. Chrome on 5192 acknowledged REVERSE DELAY TIME,
  REVERSE REVERB GATE TIME and GATE REVERB THRESHOLD. PCM verified the
  reverse segment order, changes in the legacy tempo and the positions of
  the room onset and gate closure. Five-track transport and closed-context
  recovery also passed.
- The REVERSE REVERB tap reader now shares the ring addresses across both
  channels and caches fractional offsets when TIME and GATE TIME settle.
  Two 48 kHz WASM builds rendered 576,000 stereo frames with the same SHA-256
  `ca1606012edca208cd2d0f3c46d5b22598d8590dc44c37adde09d635f88b3294`.
  The input used a sine with added impulses, two in-flight parameter ramps
  and one history wrap. The median elapsed time of four alternating offline
  runs per build was 629.10 ms before and 311.24 ms after, measured in Node
  with 128-frame blocks.
- The preamp, dynamics and stereo migration passed 142 frontend tests and
  seven freshly compiled Native CTests. The 5192 Classic panel acknowledged
  new effect edits. Direct WASM PCM verified levels, the SLOW GEAR onset,
  LO-FI sample hold, VIBRATO modulation and stereo spread. The project test
  set SLOW GEAR on shared Track FX B, exported it and restored the active
  effect and its named parameters into a new rack with the original five loops.
  The ASIO-enabled isolated host also built successfully
  (`0ca68e1c9fe9f3c696628c23eda9e7190bbbd4fe6e8cb384c74c4b7b04bd9031`
  SHA-256). The replacement command for the idle isolated WASAPI process
  was rejected by the desktop execution policy. Device-stream verification
  of the candidate remains pending.
- The shared FX mixer uses contiguous scratch copies for mono and stereo
  blocks with zero dry-path latency. Settled bypass passes through the dry
  samples while the processor keeps its history. Gain ramps and
  latency-compensated paths continue per sample.
  An eight-effect offline chain at 48 kHz, using 128-frame blocks and
  four alternating 12-second runs per build, measured the following medians.
  The old and new output SHA-256 hashes matched in each scenario.

  | Scenario | Before | After |
  | --- | ---: | ---: |
  | All bypassed | 173.79 ms | 139.22 ms |
  | All active | 176.78 ms | 141.65 ms |
  | Repeated bypass ramps | 182.82 ms | 148.27 ms |

  Reproduce locally with `node .tools/check-fx-mix-parity.mjs` against the
  retained prior WASM build. A separate pulse test proved an echo remained
  available after re-enabling a fully bypassed delay. The production build,
  eight rebuilt Native CTests and the 5192 Classic panel, transport and
  five-track project runs passed. The ASIO-enabled candidate also rebuilt
  (`0868074dd5b2a3d330e4b286ce5ca32c888852307b6a585c40767ff5f3a37c5a`
  SHA-256). The sample-chain benchmark measures processing time offline.
- The source-reader migration passed 56 frontend tests and three Native
  LooperCore, scheduler and catalog route CTests. Direct stereo WASM PCM
  verified a 1,200-frame BEAT SHIFT offset, a VINYL FLICK change from a
  500 Hz source to approximately 750 Hz at 1.5×, and exact dry playback at
  zero VINYL mix. The sibling read head and both channels of stored PCM
  were preserved. Chrome on 5192 switched the active shared slot from BEAT
  SHIFT to VINYL FLICK during playback, confirmed the live-pitch conflict on
  the first track, recovered the source settings after context close and
  reimported the five-track Memory with identical PCM. No legacy source FX
  processor was created. The transport and quantization regressions passed.
- The rhythm FX migration passed 142 frontend tests and seven rebuilt
  Native CTests. The 5192 Classic panel acknowledged the named rhythm FX
  controls, including STEP SLICER step 2 level, with no worklet errors or
  Native bridge calls. Direct stereo WASM rendering verified replay tails,
  independent Roll divisions, restored legacy FREEZE, duty-cycle changes
  and isolation of a single STEP SLICER level.
- Direct stereo rendering verified ISOLATOR's partial gate attenuation
  and independent low-band control, TWIST and GRANULAR DELAY's level and
  tail response, and WARP hold restoration. The targeted frontend suite
  passed 313 tests and three Native CTests passed. The isolated ASIO
  executable rebuilt with SHA-256
  `8acb44fc5408b462d18b7e1e9efb2d38c64680ace85e0e7b09ebb8eb224f97c2`.
- The voice FX migration passed 108 targeted frontend tests and six Native
  CTests. Direct PCM verified SYNTH at 440 Hz from a 220 Hz source, G2B at
  110 Hz, ELECTRIC pitch shift, OSC BOT tuning and separate VOCODER carriers.
  The deployed Chrome AudioWorklet rendered VOCODER from its second input,
  with silence before the carrier and a silent opposite channel.
- OSC VOC (M) passed the direct WASM test across 67- and 128-frame blocks
  at a frame above 2³². Tests covered channel filtering, last-note
  priority, release and recovery from a full queue. Chrome created
  the OSC VOC AudioWorklet after the AudioContext clock had advanced,
  acknowledged note-on and note-off sent in reverse arrival order, and
  rendered stereo PCM at the requested frames. No physical MIDI device
  was used for this test.
- The AUTO RIFF migration rendered its major-third step and lower pickup in
  direct stereo PCM. It retained 1,152 frames of alignment at 48 kHz and
  accepted the legacy 30 BPM control. The 5192 panel acknowledged AUTO RIFF
  parameter writes and initialized 45 mapped C++ effects. All three AUTO
  RIFF Playwright cases, 24 targeted frontend tests and three Native CTests
  passed. At 48 kHz, the LPF instance used 1.25 MiB of WASM linear memory, down from
  32.25 MiB in the retained pre-change build. AUTO RIFF used 1.25 MiB and
  WARP grew to 5.75 MiB. These values describe WASM memory, not process RAM.
- Direct HRM AUTO (M) PCM at 48 kHz verified two simultaneous harmony
  targets at 164.81 and 196 Hz from a 220 Hz source, return to the source
  after note release, and reset of queued notes above frame 2³². The
  measured alignment was 1,152 frames. The instance used 1.25 MiB of WASM
  linear memory at 48 kHz. The legacy and C++ private-track Playwright
  tests exercised MIDI routing and dry recovery on disconnect.
- The deployed C++ ROBOT slot acknowledged NOTE edits in both Classic FX
  groups. At 48 kHz it aligned playback at 1,416 frames, down from the
  previous 1,920-frame C++ candidate. Direct PCM checked pitch, formant,
  delayed dry and a silent opposite channel. Chrome verified PSOLA on
  stable voiced input and independent formant control on Signalsmith.
  The worklet used 1.25 MiB of linear memory at 48 kHz and 1.81 MiB at
  192 kHz. These are algorithm and memory measurements, not device latency.
  This change passed 140 targeted unit checks and four Chrome tests,
  including live pitch edits in a private track, unchanged neighboring
  audio and persistence of the Enhanced ROBOT controls.
- The LIVE_MONO +12 setting on a steady 220 Hz test sine at 48 kHz showed
  low output in both engines (peak approximately 0.00286 from an input peak
  of 0.25). The continuity test uses +7. The +12 measurement remains a
  processor-quality gap.

## Final 5192 Native deployment

- The separate checkout at baseline `67d7c0c` serves Browser and Native
  Classic on port 5192. Browser passed the panel check without a request
  to any Native endpoint. Native reached the ASIO-enabled host on 18764.
- Before the lifecycle fix, the first Realtek ASIO start worked and a
  subsequent start from a different HTTP worker failed to load the
  driver. The dedicated owner now keeps RtAudio on one COM thread. The
  first connection also keeps the device selection staged on the page
  until the stopped host applies it.
- Two fresh Chrome sessions selected Realtek ASIO in the deployed Native
  settings. Each started at 48 kHz and the driver reported 768 frames.
  Track 1 recorded a nonempty loop, played, overdubbed, stopped and
  resumed. Closing each tab during playback left the same loop playing
  with an advancing playhead. Both runs had zero additional dropouts.
  The test used muted output and removed its test loop after each run.
  The host is left listening with audio stopped.
- RC-505mkII was already streaming in the 5190 session. The isolated
  driver's probe reported that its hardware was unavailable. 5190
  continued to render with zero added dropouts during both trials.
- The targeted frontend run passed 51 checks. Five Native HTTP
  simulations passed together after restoring the original Native
  descriptor count. The four migrated Browser legacy DIST and DELAY
  controls are published only by the WASM build.

Local test receipts are in `.tools/native-asio-smoke/preview.json` and
`.tools/native-asio-smoke/preview-reopen.json`.

## Existing 5190 Native session

The 5190 ASIO session was already on the hot-replacement host. Its stopped
callback initially prevented PCM export with HTTP 409 while the status still
said running. Reapplying the saved RC-505mkII route reopened the stream in
the same process. The project revision and both loop lengths were retained.

The 5190 Classic UI switched Input FX C from active LPF to RADIO. The slot
stayed lit while the request was held and after acknowledgement 16. Callback
ticks advanced 12,084 → 13,104 → 13,144 and the dropout counter stayed at
zero over that interval. The test restored C to its original LPF settings and
bypass, and verified identical PCM hashes for the two existing loops and
unchanged settings across both shared FX groups. The test input was nearly
silent, so the audible difference was unmeasured. This validation used the
existing 5190 host. It does not validate the isolated 5192 ASIO executable.
