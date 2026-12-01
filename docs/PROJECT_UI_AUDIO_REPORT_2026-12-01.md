# WEBRC505MKII UI 与音频后端代码汇总

核对日期 **2026-12-01**。本地 HEAD 与远端 `main` 均为 [`0da6750`](https://github.com/XxX-42/WEBRC505MKII/commit/0da6750736ebf700b09f58787d61f54dd8bf86e7)。本报告覆盖 Classic 前端、Browser 音频运行时、Windows Native 桥接和核心 DSP。

## 项目现状

WEBRC505MKII 是五轨立体声 Looper。Classic 和 Tech 共用音频门面，Classic 的硬件式操作由独立的显示与控件状态层驱动。Browser 在 Web Audio 中运行，Native 由 Windows 宿主和 C++ 音频回调执行。两端均有录放叠录、效果器、节奏和工程存储的实现。可操作性、回调预算和实体设备对照分别有不同的验收证据。

## 1. UI 与状态层

| 区域 | 当前行为 | 主要代码 |
|---|---|---|
| Classic 面板 | 五轨、LCD、输入和轨道 FX、节奏区。轨道分隔采用凹槽，鼠标按 REC/PLAY 后取消额外焦点描边，键盘保留灰白焦点提示。 | [Rc505Face](../src/components/panel/Rc505Face.vue) · [TrackStrip](../src/components/panel/TrackStrip.vue) |
| 中央 LCD | 七个 Play 页面，PAGE 到首尾即停止。MENU、LOOP、TRACK、RHYTHM 和 FX 编辑在 LCD 内导航。参数页按当前字段映射到四个旋钮，播放状态、电平、Mixer 等保留各自布局。 | [显示状态机](../src/ui/rc505/Rc505DisplayStateMachine.ts) · [中央面板](../src/components/panel/CenterMainPanel.vue) · [字段编辑](../src/composables/useDeviceScreenEditor.ts) |
| 轨道操作 | REC/PLAY 管理录音、播放和叠录。STOP 单击停止，双击或长按 2 秒清轨。Undo/Redo 是独立控制层，MARK SET/CLEAR 随后端能力启用，MARK BACK 仍禁用。 | [控制解析器](../src/ui/rc505/Rc505ControlStateResolver.ts) · [轨道控制](../src/composables/useTrackStripState.ts) |
| FX 操作 | Input FX 和共享 Track FX 有 A–D 槽、EDIT 和 Bank。效果开关、编辑焦点、应用确认和灯态各有状态。大旋钮上的旧版 FLANGER 兼容行为由 `cf50e6f` 修复。 | [FX 面板](../src/components/panel/FxBankControls.vue) · [FX 状态机](../src/ui/rc505/Rc505FxControlStateMachine.ts) |
| 中央键与外圈 | SETUP 的 LOOP STATUS COLOR 按录音、播放、叠录、停止、空轨配置中央键。外圈独立支持 STATUS、LOOP POSITION、LEVEL，进度按 16 格更新。软件当前按 84 BPM 显示录制闪动，叠录期间三种外圈模式都会闪动。 | [配色存储](../src/composables/useRc505LoopStatusColors.ts) · [外圈渲染](../src/components/LoopHalo.vue) · [灯圈说明](CLASSIC_LOOP_INDICATOR.md) |
| 未启动音频 | 操作模拟轨道和灯态可预览。节奏 START/STOP 用独立 Web Audio 输出节拍。TAP TEMPO 从多次按压间隔计算 BPM。启动主音频时结束离线节拍，恢复主会话速度及已保存配色。 | [面板预览](../src/composables/useClassicPanelPreview.ts) · [离线节拍](../src/composables/useClassicRhythmPreview.ts) |

Classic 的硬件功能缺口及来源见 [UI 对齐矩阵](ui-parity/RC505_UI_PARITY.md)。硬件输入、物理端口和部分系统参数取决于对应的软件 provider。

## 2. Browser 音频后端

| 层次 | 职责与代码 |
|---|---|
| 统一入口 | [AudioEngine](../src/audio/AudioEngine.ts) 提供模式选择、能力和运行状态。录放、Mixer、FX 和 Memory 由当前后端执行。 |
| 输入与捕获 | [BrowserAudioEngine](../src/audio/BrowserAudioEngine.ts) 管理 AudioContext、音频设备、输入监听和捕获线路。原始与 Input FX 后的立体声走[共享捕获 Worklet](../public/worklets/browser-track-io.js)，逐轨选择录音源。[TrackAudio](../src/audio/TrackAudio.ts) 管理单轨录音、叠录、播放、Undo 历史和循环状态。 |
| 回放与混音 | 各轨可用独立 A–D 插入链。逐轨门控在推子后分配给共享 Track FX 总线或干声旁路，然后汇合至 MAIN。灯态可根据路由渲染确认更新。[Browser 路由 Worklet](../public/worklets/browser-track-fx-router.js) |
| 监听与 Rhythm | Input FX 后的监听信号直接进 MASTER。Rhythm 进入 MAIN，再与回放进入 MASTER。[RhythmEngine](../src/audio/RhythmEngine.ts) 配置 [RhythmProcessor](../src/audio/worklet/RhythmProcessor.ts)，运行以样本帧为基准的节奏渲染。 |
| FX 与 Pitch | [FX Worklet](../src/audio/worklet/FxProcessor.ts)、[Browser DSP Worklet](../src/audio/worklet/BrowserDspProcessor.ts) 和 [Pitch 模块](../src/audio/pitch/index.ts) 分别承接处理器执行和实时变调。共享 FX 与五轨私有插入链有不同的适配能力，带源读取或传输语义的效果尤其需要检查路由。 |
| 输出与导出 | Web Audio 输出最终送往 AudioContext destination。HQ WAV 使用[导出模块](../src/audio/export/hqWavExport.ts)和 [Worker](../src/audio/export/hq-wav-export.worker.ts)，与实时录放分开调度。 |

## 3. Native 音频后端与共用数据

`Classic UI → AudioEngine → NativeAudioEngine / NativeTrackProxy → NativeBridgeClient → Windows bridge host → C++ audio core / looper`

| 层次 | 职责与代码 |
|---|---|
| 前端控制与回读 | [NativeAudioEngine](../src/audio/NativeAudioEngine.ts) 汇总宿主能力与已确认状态，[NativeTrackProxy](../src/audio/NativeTrackProxy.ts) 适配轨道操作，[NativeBridgeClient](../src/audio/NativeBridgeClient.ts) 处理命令和响应。强依赖宿主版本的能力按运行时公开。ALL 操作走批量接口，FX reconnect 以确认状态为准。 |
| Windows 宿主 | [native_bridge_host.cpp](../native-mvp/engine-cpp/src/native_bridge_host.cpp) 是 Native HTTP 宿主，真实音频部署走 WASAPI。开发脚本检查默认端口 `17755` 的宿主健康和进程身份。[启动脚本](../scripts/start-dev.ps1) |
| 实时核心 | [native_audio_core.cpp](../native-mvp/engine-cpp/src/native_audio_core.cpp) 管理音频回调、FX、Pitch、Rhythm、路由和发布状态。[looper_core.cpp](../native-mvp/engine-cpp/src/looper_core.cpp) 实现循环与 PCM 操作。回调预算需按具体拓扑、采样率、块长和效果参数评估。 |
| Memory 与工程 | [Rc505Memory](../src/audio/Rc505Memory.ts) 是编号、名称、速度及其他设置的语义层。Browser 与 Native 分别通过[浏览器运行时](../src/audio/BrowserRc505Memory.ts)和 [Native 运行时](../src/audio/NativeRc505MemoryRuntime.ts) 提交。工程归档由 [ProjectArchive](../src/audio/projectArchive.ts) 管理。实体机 Memory 文件格式互操作仍未验收。 |

效果器目录覆盖 **53 类**。目录、可用路由、参数兼容、音质与实时性能是不同维度。逐效果证据详见 [DSP 实现矩阵](dsp/FX_IMPLEMENTATION_STATUS.md)。旧文档中的覆盖数字随版本变化，具体轨道或宿主的可用性应查运行时和代码。

## 4. 验证证据与边界

| 项目 | 结果 |
|---|---|
| 远端与本地 | 本次核对 `origin/main` 和 HEAD 均为 `0da6750736ebf700b09f58787d61f54dd8bf86e7`。当前工作树中的两个生成 Worklet 文件曾有本地换行差异。 |
| 本轮专项单测 | 当前代码重跑 **76/76**。覆盖控件、外圈、控制解析、显示状态机和 STOP。 |
| 最近本机操作验收 | 同批开发中，离线节拍捕获到输出波形，麦克风 API 调用 0 次，四次 TAP 得到 96 BPM 并测得 625 ms 拍间隔。三种叠录外圈模式测得约 717 ms 一次亮起。双击清轨及凹槽显示也有本机 Chromium 检查。 |
| 本轮部署状态 | 报告核对时，`5188` 连接被拒绝，`5188` 和 `17755` 未发现监听。上述本机操作结果来自近期开发验证。 |
| 历史全量回归 | 较早的 Native 负载分支曾通过 **2933/2933** 前端单测、**144/144** E2E 和生产构建。当前提交只重跑了上方专项单测。[历史回执](performance/20261114-loaded-autorec/regression.json) |
| Native 硬件 | 既有证据覆盖 C++ 测试、HTTP 仿真及一次真实 WASAPI 宿主构建。实体 RC-505 音频回环、实测延迟、驱动 XRUN 长稳、Golden Master 和 LED 光度仍无验收结果。[验收状态](final-parity-20261023/STATUS.md) · [WASAPI 构建回执](performance/20261114-loaded-autorec/real-wasapi-build.json) |

### Native 历史回调预算抽样

无音频设备软件台架，48 kHz、64 帧，**每回调预算 1.333 ms**。表内每场景抽样 3000 次，区别于实体端到端延迟。

| 场景 | P99 | P99.9 | 超预算 |
|---|---:|---:|---:|
| 五轨、20 私有槽常用链，附加共享 FX、Rhythm 与 LIVE_MONO | 0.506 ms | 0.750 ms | 0 / 3000 |
| 五轨、20 私有槽重载链，附加共享 FX、Rhythm 与 LIVE_MONO | 1.932 ms | 3.820 ms | 1072 / 3000 |
| Classic 八共享槽 PREAMP，Rhythm 与 LIVE_MONO | 1.146 ms | 1.370 ms | 4 / 3000 |
| Classic 八共享槽 ROBOT，Rhythm 与 LIVE_POLY | 0.954 ms | 1.426 ms | 7 / 3000 |

这些数据来自此前的固定二进制，说明重载余量不足，且部分 Classic 场景也有尾部超时。完整参数及各轮记录见[测量原表](performance/20261114-loaded-autorec/README.md)。

## 5. 运行和代码入口

| 任务 | 入口 |
|---|---|
| 前端开发 | `npm run dev -- --host 127.0.0.1 --port 5188 --strictPort`，Browser Classic 路径为 `/?audio=browser&ui=classic` |
| Windows UI 与 Native 宿主 | `npm run dev:all`，Native Classic 路径为 `/?audio=native&ui=classic`，入口端口以脚本输出为准 |
| 生产构建与回归 | `npm run build`、`npm run test:unit`、`npm run test:e2e`。[脚本清单](../package.json) |
| 硬件语义与实时验收 | [UI 对齐矩阵](ui-parity/RC505_UI_PARITY.md) · [HIL 状态](final-parity-20261023/STATUS.md) · [Native 回调测量](performance/20261114-loaded-autorec/README.md) |
