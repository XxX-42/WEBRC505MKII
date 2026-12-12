param(
    [string] $SdkRoot = '',
    [string] $Ninja = '',
    [ValidateRange(1, 65535)] [int] $NativeHostPort = 18764,
    [switch] $BuildPreview
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
if (!$SdkRoot) {
    $SdkRoot = Join-Path $root '.tools/emsdk/upstream'
    if (!(Test-Path -LiteralPath $SdkRoot)) {
        $SdkRoot = Join-Path $root '.tools/emsdk-4.0.23-download/extracted/install'
    }
}
$sdk = (Resolve-Path -LiteralPath $SdkRoot).Path
$tool = Join-Path $sdk 'emscripten/emcmake.py'
if (!(Test-Path -LiteralPath $tool)) { throw "Emscripten compiler installation not found in $sdk." }
$config = Join-Path $root '.tools/webrc505-emscripten.py'
$nodePath = (Get-Command node).Source.Replace('\', '/')
$sdkPath = $sdk.Replace('\', '/')
@"
LLVM_ROOT = '$sdkPath/bin'
BINARYEN_ROOT = '$sdkPath'
EMSCRIPTEN_ROOT = '$sdkPath/emscripten'
NODE_JS = ['$nodePath']
"@ | Set-Content -LiteralPath $config -Encoding utf8NoBOM
$previousConfig = $env:EM_CONFIG
$previousCache = $env:EM_CACHE
$previousCores = $env:EMCC_CORES
try {
    $env:EM_CONFIG = $config
    $env:EM_CACHE = Join-Path $root '.tools/emscripten-cache'
    $env:EMCC_CORES = '4'
    $buildArguments = @('-S', 'native-mvp/engine-cpp', '-B', '.tools/browser-wasm-build',
        '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release')
    if ($Ninja) { $buildArguments += "-DCMAKE_MAKE_PROGRAM=$Ninja" }
    python $tool cmake @buildArguments
    if ($LASTEXITCODE -ne 0) { throw 'C++ WASM configuration failed.' }
    cmake --build .tools/browser-wasm-build --target rc505-browser-dsp rc505-browser-rack rc505-browser-pitch --parallel 4
    if ($LASTEXITCODE -ne 0) { throw 'C++ WASM build failed.' }
    $wasmTargets = @('rc505-browser-dsp.wasm', 'rc505-browser-rack.mjs', 'rc505-browser-rack.wasm', 'rc505-browser-pitch.wasm')
    foreach ($target in $wasmTargets) {
        Copy-Item -LiteralPath ".tools/browser-wasm-build/$target" -Destination 'public/worklets'
        Get-FileHash -LiteralPath "public/worklets/$target"
    }
} finally {
    $env:EM_CONFIG = $previousConfig
    $env:EM_CACHE = $previousCache
    $env:EMCC_CORES = $previousCores
}
if ($BuildPreview) {
    $previousWasmDefault = $env:VITE_BROWSER_WASM_DEFAULT
    $previousNativeHostPort = $env:VITE_RC505_NATIVE_HOST_PORT
    try {
        $env:VITE_BROWSER_WASM_DEFAULT = '1'
        $env:VITE_RC505_NATIVE_HOST_PORT = "$NativeHostPort"
        npm run build
        if ($LASTEXITCODE -ne 0) { throw 'Browser WASM preview build failed.' }
    } finally {
        $env:VITE_BROWSER_WASM_DEFAULT = $previousWasmDefault
        $env:VITE_RC505_NATIVE_HOST_PORT = $previousNativeHostPort
    }
}
