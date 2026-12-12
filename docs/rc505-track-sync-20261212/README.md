# 五轨同步与 FX 联调记录

2026-12-12，分支 `codex/rc505-sync-20261212`，基线 `3dde6092`。参见[实施计划](../rc505-track-sync-fx-plan-20261212.md)和[验收表](../rc505-track-sync-fx-validation-20261212.md)。下列结果来自独立工作树。没有替换 5192 的页面和 18764 的演奏宿主，也没有给实机发送 MIDI。

## 从面板复测

1. 启动有新版 C++ 核心的 Native 或已构建 WASM 的 Browser。按 TRACK 2，再按 PAGE 右。K1 选择 START MODE，K2 选择 STOP MODE，K3 调 DUB MODE，K4 切换本轨的 FX 录放路径。[Browser 原位截图](track-browser.png)和[模拟 Native 原位截图](track-native.png)都是 128×64，画面一致。
2. 在 LOOP → PLAY 设置淡入淡出时间和 ALL 参与轨道。快速清轨开启时，同轨双击 STOP 优先清轨。第一下仍立即发出停轨请求。不同轨的两下、外部 MIDI Stop 及 UNDO 层不合成清轨。
3. 在 MENU 第 2 页按 K4 打开 MIDI 设置。选择发送和接收端口后分别启用。先单向核对，避免接收设备把时钟送回来源。明确 Stop 与失钟分别处理。只断时钟，保持最后稳定速度。Native 由宿主 WinMM 处理，Browser 由 Web MIDI 处理。
4. INPUT FX 或 TRACK FX 开启 DIST。用鼠标按住大旋钮拖动并反向，再切 EQ 后回到 DIST。检查 DIST，不以 MIX 代替。MENU → SETUP 第 4 个旋钮可切换 IMMEDIATE 和 HOOK。后者等旋钮经过目标值再接管，预览修改不写入已保存的模式。

## 各里程碑的证据边界

| 阶段 | 已验证 | 仍有限制 |
|---|---|---|
| M0 | 现场 Native 48 kHz，48 帧。检查前后宿主实例相同，软件五轨空。测试全部使用隔离存储、虚拟输入或模拟器。 | 软件空轨不能说明外接 RC-505 未在演奏。未读实机固件号。 |
| M1 | [鼠标测试](../../tests/e2e/classic-fx-mouse-drag.spec.ts) 单次 24/24，零重试。JS、WASM、Native 模拟端 × INPUT、共享 TRACK × A–D。[逐步读数](fx-drag.json)包含请求、执行、参数与峰值。 | 主要用 DIST → EQ → DIST。未逐个实测全部效果或物理端口。 |
| M2 | [共用调度](../../native-mvp/engine-cpp/include/rc505_transport.hpp)按帧执行。48 kHz、120001 帧无参考首录，两端得到约 95.9992 BPM。首录确认期间的用户改速优先，宿主回读不会重复写回。 | 节奏、外钟、短录和旧档缺原速按独立条件处理。 |
| M3 | [生产构建面板脚本](../../scripts/test-rc505-track-panel.mjs)双端都经过真实鼠标，TRACK 2 FX 关开、FADE 与 LOOP、退出重进、录放、双击清轨、立即重录均通过。 | 实体淡变曲线、按键响应时序未测。 |
| M4 | WAV 与实际渲染帧验证了定长、节奏录入、叠录和混录。两次量化分别得到 88200 帧。关闭节奏时已有两条同步循环，第三轨按预约帧开录。另一次双击清轨撤销预约。 | 当前设备提供选定的立体声对，实时面板仅提供 INPUT MIX 和 RHYTHM。不能从已有混音还原独立 MIC/INST。混合 SINGLE/MULTI 的冲突策略需实机核对。 |
| M5 | 保调、变调、倍速、半速、循环尾切速、SYNC ADJUST 和速度回读已进入共用处理路径。合成稳态音的保调误差约 1.11 音分以内。 | 保调听感、瞬态尚无实机参照。叠录和特殊源读取型效果仍受原速路径限制。 |
| M6 | [Browser](../../tests/unit/browserRc505Midi.spec.ts)与[Native](../../native-mvp/engine-cpp/tests/native_midi_clock_test.cpp)覆盖收发、起停、失钟、重锁。模拟 123.45 BPM 持续 60 秒，2963 个 F8，时间误差 P50/P99/最大值约 0.5/0.99/1 ms。 | 为合成时基。未测实体 MIDI、接收端相位、浏览器后台节流、Continue 或歌曲位置指针。 |
| M7 | 五轨 C++ WASM 工程导入、拒绝与恢复、音频上下文关闭后导出及重载的 PCM 对照通过。Native 模拟验证了损坏摘要拒绝、Memory 内部切换保留直通和 PAN。 | 缺原速的旧档保留未知。没有验证 Roland 二进制格式。 |
| M8 | 网页类型检查、生产构建和 6 份许可检查通过。模拟 CTest 25/25，生产配置无设备 CTest 45/45。WASM 传输脚本 9 组、原 DSP 28 组。 | 生产配置另 3 项会访问设备，未运行。全量 E2E 和实机验收分列。 |

## 声音和回调

同一 440 Hz 输入，旁路峰值 0.1。A 槽大旋钮反向拖动依次经过 54、40、20、47，松手后 51 保持 5 秒，MIX 35、TONE 8 不变。WASM INPUT 与 TRACK 峰值均约 0.45952，模拟 Native INPUT 约 0.45950，兼容 JS 两路约 0.87371。JS 音色与 C++ 有差异。Native 共享 TRACK 在鼠标测试中仅核对执行回执，音频另用 [C++ PCM 测试](../../native-mvp/engine-cpp/tests/rc505_macro_pcm_tests.cpp)核对。三倍增益回归另有[串联连接测试](../../tests/unit/browser-shared-fx-serial.spec.ts)。

[三轮回调对照](v7.md) · [最后一轮数据](v7-summary.json) · [构建与负载记录](v7-metadata.json) · [复测脚本](../../bench/track-sync/README.md)

末轮系统忙碌度 36.36%。新版 48 帧三种工况共 30000 次无超预算。128 帧稳定播放 4 次、叠录调参 0 次、变速 6 次超预算，各 10000 次。最大 14.484 ms。高负载轮次 48 帧也出现超预算。没有检测到整块静音、非有限值或 new/new[] 调用。未连接驱动，不能据此给出物理 XRUN、耳机延迟或长稳结论。

## 回归结果

- 完整单测第一轮 3410/3410。增加测试后的最后一轮 3412/3415，两个文件中的 AUTO RIFF、HRM AUTO、STEP SLICER 三项超过 5 秒。保持原限时，单 worker 单独复测这两个文件 22/22。未获得最终 3415 项单次全绿记录。
- [首次全量 E2E 失败清单](e2e-first.json)记录 247 项中 156 通过、91 失败、0 跳过、0 重试。该轮持续 45.2 分钟，运行期间仍有代码与测试合入。失败涉及旧 Tech 入口、旧版字段和 Memory 前提、动态导入了另一份模块、超时等。未逐项排除产品回归，不能把所有失败归为旧用例。
- 后续分组复测覆盖旧 JS 捕获与立体声读写、工程恢复、Native PAN 与 Memory、双击清轨、FX 预览和旧 FLANGER。以上与鼠标 24 项均独立计数，不抵扣全量失败。
- [Classic MIDI 浏览器测试](../../tests/e2e/classic-midi-routing.spec.ts) 1/1。使用虚拟端口从 MENU 操作收发，确认 100 BPM 失钟保持、设置关闭后续发以及单次 Start 与 Stop。没有向实际设备发消息。

- [Memory 与 MOMENT](../../tests/e2e/rc505-semantic-controls.spec.ts) 2/2。兼容 JS 通过实际 WRITE 组合键写入 01，切到 02 后恢复副本保留未保存音量 23，回到 01 后为已保存的 137，左右声道首样本为 0.25 和 −0.5。默认 Browser 通过 FX 参数左页切到 MOMENT，按键松开、指针取消、丢失捕获和失焦均释放。

## 复测条件

按[构建说明](../browser-wasm-engine.md)生成同版资源。仅有源码且缺少四个生成文件时会运行旧 JS。可用 `?audio=browser&dsp=wasm&transport=wasm` 显式指定 C++ 路径。独立验证时不要占用正在演奏的宿主、浏览器存储和 MIDI 输出。

- 鼠标测试设置 `FX_E2E_SLOTS=ABCD` 和 `NATIVE_BRIDGE_SIMULATION_EXECUTABLE`，使用无设备模拟器、单 worker、零重试。
- 量化脚本 `node scripts/test-browser-wasm-quantize.mjs` 可用 `RC505_TEST_UI_PORT` 指向隔离页面。工程恢复与传输脚本本次以端口替换副本在 5319 运行。
- 本次生产宿主 SHA-256 为 `4A57BDC95DFBCCAE519CBA9690A878971F25E47B2CC3A909A209944AB2509B84`。现场停演并核验可读的恢复副本后再更换。
