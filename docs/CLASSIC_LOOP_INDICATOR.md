# Classic Loop Indicator modes

The official [RC-505mkII Parameter Guide v1.3](https://static.roland.com/assets/media/pdf/RC-505mk2_Parameter_eng04_W.pdf), SETUP section (printed p. 30), documents `STATUS`, `LOOP POSITION`, and `LEVEL`; it describes the latter two as loop position and playback level. The Classic LCD now exposes this choice at `MENU > SETUP > LOOP INDICATOR`.

This implementation stores only the UI preference `webrc505_classic_loop_indicator_mode` in local storage. It does not write Memory, project archives, or loop PCM.

Before audio starts, the SETUP selector and its panel encoder change a temporary mode for all five preview rings. Use REC/PLAY to start a simulated phrase. STATUS follows its status and measure, LOOP POSITION sweeps a two-measure phrase, and LEVEL shows a simulated peak envelope during playback or overdub. Startup discards the preview mode and restores the saved selection. The live ring then reads the active runtime's track state, position, or real meter.

| Outer-ring mode | Empty | Stopped with phrase | Recording | Overdubbing | Playback |
|---|---|---|---|---|---|
| STATUS | Off | Steady | Tempo blink | Tempo blink | One-measure position |
| LOOP POSITION | Off | Off | Off | Blinking phrase position | Phrase position |
| LEVEL | Off | Off | Off | Blinking playback level | Playback level |

In Classic, open `MENU > SETUP` and page right for `LOOP STATUS COLOR`. The five fields apply to the central REC/PLAY keys on all tracks. The official guide (p. 33) specifies OFF, RED, GREEN, AMBER, BLUE, PURPLE, CYAN, and WHITE. Defaults are red for recording, green for playback, amber for overdubbing, and off for stopped or blank. Changes made before audio starts apply to the simulated track states. Audio startup restores the saved colors. Changes made with audio running are saved to this browser.

Playback progress and level advance by whole lamp positions. The Classic ring uses 16 positions estimated from the front photo, with a shared diffuser across adjoining lit positions. The red outer STATUS color follows the BOSS front photo, which shows a green center key and a red outer arc. The guide specifies the outer behavior without an outer color table. The arc sweep, hue in each mode, and half-beat blink duty are software approximations. Recording, finishing, and overdubbing use the 84 BPM capture indication. During overdub, LOOP POSITION and LEVEL keep their data and blink the lit cells. One cell is used as a capture cue if the value is zero or unavailable. The phase starts when the UI observes the capture state. Playing position uses the reported read-head and committed loop duration, folded into one measure at the current BPM and meter. Missing runtime position or duration leaves the playback sweep unlit.

`LEVEL` uses the runtime peak meter. Browser meter readings come from the Browser track's post-fader, pre-shared-Track-FX meter while its audio context is running. Native readings are shown only when the connected host advertises its callback track-meter provider; otherwise the ring reports unavailable. These runtime readings and browser/native software tests are not hardware validation.
