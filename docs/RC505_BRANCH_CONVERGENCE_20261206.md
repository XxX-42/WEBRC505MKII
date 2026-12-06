# RC-505 分支收敛记录

旧 4197 使用 207cf151。此次候选从这一提交创建。发布基线为 a573a9f5，保留 4197 的五个后续提交。原始本地 main 工作树落后发布线 297 个提交，包含用户未跟踪资料。

本记录将已由发布主线承接的 104 个旧分支标记为停止承接新开发。Git 引用和 124 个原注册工作树仍可查阅；25 个带本地改动的原工作树保留。以下 16 个独有补丁支线仍需逐项复核。

## 迁移范围

| 改动 | 来源 | 接收 |
|---|---|---|
| 外圈尾部、叠录进度、已录暂停红灯和新轨满档 | 081367ad | d0c2e348 |
| 量化录音跨小节帧边界 | 3cfddc56 | 65e157ce |
| 叠录写入缓冲储备和同一回调路径回归 | 0b0dadad | f8f01793 |
| Native INPUT THRU 队列拒绝后的真实状态回读 | 832c4d9c | 1c334c69 |
| 工程移植、保护、恢复及静默导入 | 7611d9c1、a32eb9df、d2352781 | ed0350cb、8a88404e、4250c78b |
| 浏览器总输出录制、未导出保护及恢复 | f07af4ed、3191bc2d、8152ca05 | 763cec5f、1b3ffa71、c1ea8caa、52738a44 |
| 隔离 Demo 和能力检查 | bd6180a8、32211eec、1966448a | 8a5f09a8、a976da66、6accc56c、4883ea55 |
| 网页会话工具和 Native 负载读取 | 081367ad 的诊断模块、1024 帧软件参考 | 52738a44 |

硬件 LCD 与 Classic MENU 保留现有入口。网页设置中的会话工具承接工程、演出录音、Demo 和负载诊断。ROI 的其他字体候选、实验数值和未提交资料继续作为参考来源。

## 已弃用 · 原提交已在发布历史（19 条）

- codex/browser-core-reliability-20261028 · e33a4683
- codex/fx-lcd-knobs-main-20261202 · a573a9f5
- codex/midi-sync-start-20261029 · 20a75985
- codex/native-fx-reconnect-ack-20261023 · 71b58f29
- codex/rc505-classic-ui-parity-20261022 · a710f21c
- codex/rc505-confirmed-ui-fixes-20261114 · bd530c55
- codex/rc505-control-map-v2-confirmed · 172a7066
- codex/rc505-hil-parity-final-20261023 · 72b9a889
- codex/rc505-input-fx-monitor · 5200f1b2
- codex/rc505-loaded-gate-20261114 · c543c674
- codex/rc505-native-alltransport-20261029 · 400af3c7
- codex/rc505-native-autorec-20261114 · 41756410
- codex/rc505-native-pan-20261114 · 61372d27
- codex/rc505-parity-final-20261028 · 45ffc376
- codex/rc505-parity-integration-20261028 · 184aae0f
- codex/rc505-regression-close-20261107 · d9219f71
- codex/rc505-wasapi-validation-20261114 · 41756410
- codex/vite-cold-start-20261022 · 5e2bd94d
- codex/web-language-settings · 207cf151

## 已弃用 · 补丁在发布历史匹配（78 条）

- codex/audio-context-128-gap-sentinel-20261029 · ad828033
- codex/bounce-rec-failure-20261028 · 1ef87e4e
- codex/browser-audio-frame-recovery-20261029 · 885454aa
- codex/browser-audio-startup-20261028 · 7d8d5aed
- codex/browser-autorec · 60efa614
- codex/browser-autorec-rc505 · 0cd1edb4
- codex/browser-capture-continuity-20261028 · 3c06866f
- codex/browser-frame-gap-regression-20261029 · f0b0a47c
- codex/browser-loop-sync-20261028 · e87edb28
- codex/browser-loop-sync-doc-20261029 · 58ca43de
- codex/browser-oneshot-20261028 · b0467f7f
- codex/browser-oneshot-bounce-regression-20261028 · 845f4f90
- codex/browser-recovery-persistence-20261028 · 86907277
- codex/browser-reverse-semantics-20261028 · 1f7884c8
- codex/browser-rhythm-loop-sync-audit-20261029 · abc7ece1
- codex/browser-rhythm-phase-20261029 · 5238d39b
- codex/capture-dispose-errors-20261028 · c34dcd60
- codex/capture-error-diagnostics · ca0a89c3
- codex/capture-retry-stop-suppression · bf017115
- codex/classic-autorec-armed-blink-20261028 · 649a5a1c
- codex/classic-feature-20261029 · 66404a1a
- codex/classic-passive-rim-20261107 · ddf459b1
- codex/clear-idlepool-fix-20261029 · 877d64bd
- codex/clear-rec-pool-race-20261029 · ade03dc4
- codex/closed-context-export-status-20261107 · c8c9c33d
- codex/closed-context-scenes-20261107 · be9975c6
- codex/e2e-capture-readiness-mock-20261028 · b40470cb
- codex/fix-overdub-stop-race-20261028 · 67c84c72
- codex/hq-r2-r3-e2e-20261107 · 48437353
- codex/lcd-regression-20261107 · 8cf33581
- codex/lcd-status-priority-20261107 · cbf745bd
- codex/livepoly-tempo-follow-20261029 · e2333efd
- codex/livepoly-tempo-follow-safe-20261029 · b92b3a82
- codex/midi-audio-frame-mapper-20261029 · 4fd2a403
- codex/midi-clock-monitor-20261029 · 047c8f54
- codex/midi-clock-phase-reset-20261029 · 2a0edf86
- codex/midi-frame-anchor-20261029 · de3cabb6
- codex/midi-frame-fa-projection-20261029 · 881a76da
- codex/midi-source-select-20261029 · a0808943
- codex/native-baseline-failures-20261029 · 433b95bc
- codex/native-import-operation-id-20261029 · 83effea6
- codex/native-import-undo-20261029 · 1fb3969e
- codex/native-loop-frame-scheduler-20261029 · 7aee6385
- codex/native-phase-provenance-20261029 · d905bf8c
- codex/native-record-tempo · ded2c768
- codex/native-rhythm-ack-20261107 · aa4680ce
- codex/native-rhythm-quantize-vertical-20261029 · 228184ce
- codex/native-track-reverse · 84649c62
- codex/native-track-tempo-metadata-20261029 · b4b7bf44
- codex/rc505-autorec-fixture-20261028 · 6eaffcb4
- codex/rc505-cancel-media-type · 8999e059
- codex/rc505-classic-pan-thru-20261023 · 3f7e0f0a
- codex/rc505-final-browser-memory-20261023 · 4dc1b2da
- codex/rc505-final-callback-telemetry · 608d42dc
- codex/rc505-final-harness-20261023 · b052e425
- codex/rc505-final-memory-20261023 · aaa032ae
- codex/rc505-final-portable-warnings-20261023 · f9fe032d
- codex/rc505-final-settings-20261023 · a6310cbd
- codex/rc505-final-software-baseline · 053e50a8
- codex/rc505-final-status-docs-20261023 · 8dae2440
- codex/rc505-final-status-refresh-20261024 · 62fbfa1f
- codex/rc505-final-unit-fixtures-20261023 · e65fe117
- codex/rc505-final-visual-20261023 · 8746a958
- codex/rc505-midi-clock-estimator-20261029 · 8538146b
- codex/rc505-midi-recent-clock-evidence-20261029 · 286bf9f1
- codex/rc505-midi-sync-pending-start-20261029 · a6f1bf5c
- codex/rc505-multi-candidate-restore-test-20261029 · 833de073
- codex/rc505-native-memory-e2e-20261023 · 356c19eb
- codex/rc505-native-memory-unknown-20261023 · 193851fd
- codex/rc505-native-replacement-fix-20261023 · c90cfeec
- codex/rc505-native-rhythm-20261029 · 8f7c2e12
- codex/rc505-native-rhythm-ui-sync-20261029 · 8bbaec64
- codex/rc505-sync-controls-20261029 · bd544e02
- codex/rc505-ui-parity-doc-refresh-20261029 · 913207e3
- codex/rhythm-start-20261107 · ab7b48d5
- codex/stop-idempotent-20261028 · 036e58b5
- codex/ui-e2e-classic-parity-20261028 · 1327c960
- codex/visual-p1-minimal · cf5e60af

## 已弃用 · 已移植本次选定的功能（7 条）

- codex/rc505-roi-a · 3346a49b
- codex/rc505-roi-b · e794420f
- codex/rc505-roi-c · 2c32c992
- codex/rc505-roi-d · 5c804557
- codex/rc505-roi-e · b5501d44
- codex/rc505-roi-integration · 081367ad
- codex/rc505-roi-native-load-1024 · ff958dd3

## 仍待复核（16 条）

- codex/browser-bounce-20261028 · cb264f35
- codex/browser-dub-modes-20261028 · edba2842
- codex/browser-loop-sync-audio-20261028 · 52d8d7b8
- codex/browser-rhythm-phase-loop-sync-20261029 · b0267ae5
- codex/external-clock-sync-audio-frame-20261029 · 41c61f1f
- codex/native-bounce-20261028 · 36517663
- codex/native-bpm-intent-20261107 · e45a630b
- codex/native-loop-sync-quantized-20261029 · e3c2723f
- codex/native-oneshot-20261028 · d9679b30
- codex/native-tempo-receipt-20261107 · c5f25ad4
- codex/rc505-final-fx-20261023 · 38478acc
- codex/rc505-final-mark-20261023 · 84781f01
- codex/rc505-memory-ui-20261023 · 9727f6da
- codex/rc505-native-dub-modes-20261028 · 926076e0
- codex/rc505-native-rec-action-20261024 · a8d3ad25
- codex/rc505-native-rec-action-integration-20261028 · 1e083cfb
