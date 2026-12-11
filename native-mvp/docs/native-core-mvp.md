# Native Audio Core MVP

## Goal

Keep the current Web UI as the MVP shell and move only the realtime audio path into a native C++ engine.

## Build Native Host

```powershell
cmake -S native-mvp/engine-cpp -B native-mvp/build-v145 -G "Visual Studio 17 2022" -T v145 -A x64
cmake --build native-mvp/build-v145 --config Release --target native_bridge_host
native-mvp\build-v145\Release\looper_core_tests.exe
```

If `cmake` is not on `PATH`, use:

```powershell
D:\Applications\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe -S native-mvp/engine-cpp -B native-mvp/build-v145 -G "Visual Studio 17 2022" -T v145 -A x64
```

## Run Native Host

```powershell
native-mvp\build-v145\Release\native_bridge_host.exe
```

The host binds to `http://127.0.0.1:17755`.

For the browser UI, the host accepts cross-origin requests only from the
project's exact local Vite origins: `http://localhost:5173`,
`http://127.0.0.1:5173`, `http://localhost:4173`, `http://127.0.0.1:4173`,
and the Playwright UI test origins on port `4174`. It exposes only the
`Content-Type` header for `GET`/`POST` preflights, does not allow credentials,
and rejects POST requests whose `Origin` is absent or outside that allowlist.
Serve the UI on one of these loopback origins; the bridge is not exposed to a
LAN interface or arbitrary remote web pages.

## ASIO Round-Trip Test

Build the host with `-DENABLE_ASIO=ON` and
`-DASIOSDK_DIR=<extracted ASIOSDK directory>`. The Windows build was verified
with Steinberg ASIO SDK 2.3.4. Start that host, then run
`npm --prefix webaudiotest run build` and
`npm --prefix webaudiotest run preview -- --host 127.0.0.1 --port 4173 --strictPort`.

Connect the selected ASIO output to the selected ASIO input and start the
test in the browser. The result displays the signal's round-trip delay in
milliseconds using the actual stream sample rate. The host returns an error
when the return signal is absent or an active Native ASIO stream is using
the driver.

The monitor button routes the selected ASIO input to the Realtek WASAPI
playback device in the Native host. The browser holds the control
connection while monitoring. The displayed one-way software latency is a
smoothed measurement from the ASIO input callback to the WASAPI output
callback using the same monotonic clock. Stop monitoring before starting
a round-trip measurement.

Changing the requested ASIO buffer while monitoring reopens the stream
and refreshes the actual frame count. Once monitoring begins, the selector
uses the buffer range advertised by the active ASIO driver.
When the RC-505mk2 exposes only its current size, use its driver settings
button. The page pauses monitoring while the BOSS window is open and
reopens the stream with the driver default after the window closes.

## Frontend

```powershell
npm install
npm run build
npm run dev
```

The Web UI will enter `NATIVE AUDIO UNAVAILABLE` if the host is not running. It will not fall back to the old Web Audio path.
