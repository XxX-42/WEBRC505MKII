# WEBRC505MKII 五项音频与工程验收

审计参考为 `0da6750`。本地集成分支从 `bd530c5` 开始，该提交只在审计参考上增加 UI 和音频后端汇总报告。

| 项目 | 实现与专项证据 | 专项状态 |
| --- | --- | --- |
| 循环同步与连续叠录 | 首轨 BPM 根据实际 PCM 帧数和采样率计算。多小节边界从真实 PCM 回环累积计算，避免逐小节取整。Chromium 从实际 Master 输出识别 A、A+B、Undo 后 A、Redo 后 A+B，以及第二次叠录的新成分。 | PASS |
| 工程保存与恢复 | 扩展现有 RC505ME1 和 Memory 事务。区分作品内容与事务修订，LCD 支持 SAVE、DISCARD、CANCEL 及切换前恢复。两个全新 Chromium 配置之间核对五轨十声道的所有 Float32 样本、6/8、99.73 BPM 及作品参数。 | PASS |
| Browser 首次访问 | 空偏好进入 Browser，已保存 Native 偏好与 URL 入口均有效。隔离 DEMO 经实际五轨混音和 FX 播放，零麦克风请求。综合流程由 LCD 录音准备入口发起一次虚拟输入授权。 | PASS |
| 实时缓冲与负载 | Chromium 在 50 ms、100 ms 下保序提交两轨立体声补丁，500 ms 溢出时两轨均恢复原 PCM。Native 48 kHz／1024 帧的五轨常用 FX、Rhythm 与 Pitch OFF 配置连续两轮各 3,000 次回调均未超时。256 和 512 帧仍有超时样本。 | PASS |
| 演出录制 | 从 Browser 软件 Master 并联取样，使用有界共享 PCM 和 Worker 写入立体声 WAV。冻结版五轨专项独立解码出 44.1 kHz、双声道 PCM16、2,673,792 帧，共 60.630 秒。分段检查通过了推子、FX、Rhythm、THRU、叠录、启停及有效尾部。 | PASS |

## 可重跑的证据

- [循环时钟和 Chromium 叠录输出](../tests/e2e/browser-continuous-overdub-audio.spec.ts)
- [五轨工程样本精确往返](../tests/e2e/browser-complete-project.spec.ts)
- [首次访问到工程恢复和 WAV 导出的完整操作](../tests/e2e/browser-musician-project-flow.spec.ts)
- [五轨 60 秒演出与 WAV 独立解码](../tests/e2e/browser-performance-recording.spec.ts)
- [浏览器阻塞数据与 PCM 回滚](performance/20261201-browser-overdub/README.md)
- [Native 回调负载与失败样本](performance/20261201-roi-native/README.md)
- [两种皮肤、两种分辨率的 LCD 外冻结检查](../scripts/check-frozen-panel.mjs)

## 实现入口

| 范围 | 入口 |
| --- | --- |
| 精确循环相位、量化录音、叠录播放 | [Transport](../src/core/Transport.ts)、[TrackAudio](../src/audio/TrackAudio.ts) |
| 完整工程、保存状态与换槽 | [Rc505Memory](../src/audio/Rc505Memory.ts)、[Browser Memory](../src/audio/BrowserRc505Memory.ts)、[Native Memory](../src/audio/NativeRc505MemoryRuntime.ts)、[LCD 工程流程](../src/composables/useLcdProjectWorkflow.ts) |
| Browser 默认、能力检测、独立试听 | [音频模式偏好](../src/audio/audioModePreference.ts)、[能力检测](../src/audio/browserAudioCapabilities.ts)、[试听](../src/audio/BrowserLoopDemo.ts)、[静态部署头](../public/_headers) |
| Browser 缓冲、Native 负载 | [轨道 Worklet](../public/worklets/browser-track-io.js)、[Native 负载显示](../src/ui/rc505/nativeLoadScreen.ts) |
| Master PCM、WAV Worker | [Browser Master 录制](../src/audio/export/BrowserPerformanceRecorder.ts)、[录制 Worklet](../public/worklets/browser-performance-recorder.js)、[WAV Worker](../src/audio/export/performance-wav.worker.ts) |

## 验收范围

实体 RC-505mkII 延迟和 XRUN 为 **BLOCKED**。Windows 只读设备清单未发现 RC-505、BOSS 或 Roland 端点，Native 回调数据来自软件基准。工程往返按同一后端验证。浏览器设备授权由虚拟输入代替。RC505ME1 持久化 PCM 和配置。Undo／Redo 与 Mark PCM 由现有 Browser 上下文恢复保留，便携文件沿用旧格式的历史保存边界。

## 已核对的本机证据

- 生产构建及 6 份许可文件校验通过。全量 Vitest 为 246 个文件、3,125/3,125 用例。
- 面板冻结为 4/4。1920×1080 和 1366×768 下，Classic 的 66 个控件及 Tech 的 77 个控件在身份、标识、样式和坐标上均一致。遮罩 LCD 后截图逐字节一致。
- Browser 冷启动从 Vite 进程启动计时，Classic 可操作为 13.764 秒，虚拟输入和输出就绪为 14.094 秒。隔离模拟桥接的 Native 冷启动为 11.920 秒就绪，12.860 秒可操作。两次均核对 COOP／COEP。Vite 监听范围和 HMR 检查通过。
- 集成源码的 MSVC Release 便携 CTest 为 57/57，Native 模拟桥接 CTest 为 18/18。后者覆盖复核宿主重连、HTTP 回执、Memory、ALL、FX 和遥测。物理设备验收单独记录。
- Native 最终源码的 48 kHz／1024 帧台架两轮各执行 3,000 个回调，零超预算、零跟踪分配。P99.9 为 7.323 和 5.206 ms，预算 21.333 ms。相同负载的 512 帧第二轮有一次超时。LCD 同时显示这两档实测边界和实时回读可用程度。
- 冻结版 PCM16 WAV 的 SHA-256 为 `6dd365239b2c5fd9de330271d9338749c8184eedcce773cff81ce3e5cf745f44`。以 Python `wave` 独立读取了采样率、样本位宽、声道数和总帧数。
- 基线单测两处失败来自旧的循环分页假设。以同一测试复现 `bd530c5` 的失败，更新断言后保留首尾停止和 Native 恢复候选的完整操作标识验证。
- 一次完整 E2E 观测到 Browser 录音回调时间线跳过 128 帧。应用拒绝了不连续的捕获。综合流程现在等待同一会话的真实 PCM 补丁才继续，后续本机专项 5/5 通过。回调跳过的来源尚未确定。 [回调证据](roi-browser-audio-r5.md)

## 最终回归门禁

软件冻结源码为 `d7ed342f0d05811b9a35493d253dadbb159bf180`。单次完整 Playwright 执行 191/191，失败、重试和跳过均为零。真实 Chromium 综合流程五阶段均通过。从全新会话试听，到双轨同步录音、叠录、Undo／Redo、FX／Rhythm 和导出工程，再在独立会话导入 PCM 后继续演奏并导出 WAV。

相对 `bd530c5`，冻结源码的 Git 统计为 83 个文件，新增 6,590 行、删除 223 行，含测试及原始性能回执。核心改动集中在现有时间轴、Memory 事务、Worklet 传输和原有 Master 输出节点。总报告提交仅补充验收说明，软件与测试源码以冻结提交为准。

前一轮共 187 项通过，2 项失败，综合流程的后两项未执行。其中一次为上文记录的缺帧，另一项发现无编号空白工程完成干净基线后误显示为 SAVED。冻结版的新工程显示 NEW，编辑后显示 EDITED，已保存的编号工程显示 SAVED。所有旧用例保留原重试设置和超时预算。

| 验收 | 结果 | 状态 |
| --- | --- | --- |
| 生产构建 | Vite 和许可校验通过 | PASS |
| Vitest | 3,125/3,125，246 个文件 | PASS |
| Playwright | 191/191，单次执行，零重试，零跳过 | PASS |
| Native Release 便携／模拟桥接 | 57/57 和 18/18 | PASS |
| 整机面板冻结 | 4/4，两个皮肤、两个分辨率 | PASS |
| 声卡与实体 RC-505mkII | 物理延迟、驱动 XRUN 和真实硬件连续运行 | BLOCKED |
