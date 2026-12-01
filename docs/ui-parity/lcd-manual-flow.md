# RC-505mkII LCD evidence flow

The English Owner’s Manual eng04 contains 34 independent 128×64 LCD figure images, placed 42 times on 12 pages. The [state manifest](lcd-manual-flow.eng04.json) locates every figure by PDF page and image reference and records its controls, confidence, and the corresponding application state. The [source manual](https://static.roland.com/assets/media/pdf/RC-505mk2_eng04_W.pdf) supplies the reference images. They are comparison evidence, not product assets.

## Forward implementation order

1. Start at Play and the seven display variants. Verify PAGE navigation and the MIXER entry. Use the four documented MIXER figures to check strip positions and available gain and meter bindings.
2. Verify the TAP editor and the WRITE/CLEAR branch. The two choices use encoders 1–2 and 3–4 respectively. Existing Memory transactions own success/failure. EXIT cancels selection without committing.
3. Follow LOOP to the REC and TRACK pages, then LOOP page 2 to RHYTHM and FX. Verify actual field values and their encoder indices for each pictured page. Confirm LOOP changes the selected track while the TRACK editor is open.
4. Follow MENU through pictured categories. The middle group, missing nested pages, and provider-limited functions remain explicit gaps. The Owner’s Manual refers to USB on encoder 2 and FACTORY RESET on encoder 4. Do not invent a missing MENU page solely to place those labels.
5. Measure each supported screen at the same data, position and resolution. Mark picture-only data such as factory Memory names, meters, knob-lock icons and cable state as example values in test fixtures.

The forward order provides DAG-style work sequencing. Actual hardware navigation also includes PAGE ←, EXIT, and changes within the same screen. Manual wording, illustration order, and software convenience paths have separate evidence levels in the manifest.

## Current evidence

- MENU first page 533 has native-height, proportional open-source Tiny5 lettering with per-resolution glyphs. A panel-position comparison of MENU, INPUT, OUTPUT and MIXER exists for all five profiles. This is a word-level comparison, not a whole-page pixel pass.
- 355, 367, 371 and 375 have dedicated Tempo and Memory renderers and were captured through real Browser controls. They retain current application values. Pixel-region checks cover the WRITE/CLEAR chooser and destination layouts.
- Browser screenshots reached 28 of the 34 figure references. Xref 298 is a second example of the Memory Number screen. Five figures lack a matching deployed screen or the required physical provider.
- The manual-path browser regression exercises MENU to MIXER and EXIT, LOOP to REC, TRACK paging and in-editor track selection, RHYTHM paging, and all four WRITE/CLEAR encoders through cancellation.
- Known gaps include physical INPUT / phantom / USB / factory reset, per-channel physical I/O and Native stereo meter readback, exact hardware SETUP pages, and capability-limited REC/FX/RHYTHM parameters. PLAY/SETUP examples alone do not establish physical firmware return-stack details or wrapping behavior.

## Play and Mixer comparison

The comparison uses the original 128×64 illustrations on PDF pages 8–9 and Classic LCD crops captured in place at 1920×1080 with the 128×64 raster profile. The comparison normalizes crops onto the logical grid and excludes values whose hardware and software inputs cannot be held equal. Pixel overlap is measured with foreground IoU, so empty background cannot inflate the score.

- Play uses a disposable Browser session at Memory 01, Memory01, and 120.0 BPM. Track status, phase and FX readbacks are seeded to the pictured state where known. The fixture does not establish exact phase at the time the manual illustration was captured. Bank lettering, cable and lock symbols, and fault feedback are outside the pixel score.
- LOOP LEVEL and the Mixer track page additionally show independent readings from a real Browser audio graph fed asymmetric stereo fixtures. The manual does not supply the audio samples used in its examples, so it cannot validate the meter heights.
- Mixer keeps four documented panels in order with TRACK5 inserted for software access to the fifth track. Physical inputs and outputs with no readback remain unavailable. Gain comparisons use the documented example value on supported channels.
- Browser navigation checks click the actual PAGE, ENTER and EXIT controls. They cover both directions, non-wrapping boundaries, return to each of the seven Play pages and knob readback for supported track and MAIN controls. The software navigation checks do not establish unpictured firmware behavior.

Foreground overlap across the chosen regions rose from 31.85% to 49.62%. The score measures image overlap only. The remaining differences include Play font shapes and spacing, Mixer header and strip labels, and I/O values the software cannot read.

| Manual figure | LCD | Before | After |
|---|---|---:|---:|
| 216 | MEMORY NUMBER | 21.52% | 40.27% |
| 298 | MEMORY NUMBER example | 21.31% | 41.90% |
| 220 | TRACK STATUS | 53.34% | 73.56% |
| 272 | LOOP TRACKS | 23.31% | 43.63% |
| 276 | LOOP STATUS | 13.12% | 49.22% |
| 280 | LOOP LEVEL | 23.08% | 41.89% |
| 284 | INPUT FX | 46.27% | 60.68% |
| 224 | TRACK FX | 41.83% | 58.66% |
| 240 | MIXER input | 15.75% | 18.04% |
| 252 | MIXER tracks 1–4 | 19.85% | 25.77% |
| 244 | MIXER output | 24.30% | 36.03% |
| 248 | MIXER master | 23.71% | 32.87% |
