$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (!(Test-Path (Join-Path $root 'dist/index.html'))) { throw 'Build the browser project first.' }
foreach ($target in @('rc505-browser-dsp.wasm', 'rc505-browser-pitch.wasm')) {
    if (!(Test-Path -LiteralPath (Join-Path $root "dist/worklets/$target"))) {
        throw 'Build the WASM preview with scripts/build-browser-wasm.ps1 -BuildPreview first.'
    }
}
$node = (Get-Command node).Source
$listener = Get-NetTCPConnection -State Listen -LocalPort 5192 -ErrorAction SilentlyContinue
if ($listener) { throw 'Port 5192 is already in use.' }
$server = Start-Process -FilePath $node -ArgumentList 'node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 5192 --strictPort' -WorkingDirectory $root -WindowStyle Hidden -PassThru
Write-Output "Browser preview PID $($server.Id)"
