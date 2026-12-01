# Browser 综合流程 r5 捕获中断证据

冻结源码 `9a602e90120a665349fcdb139f9db73cfc5db61d`。用例 `browser-musician-project-flow.spec.ts` 在第三阶段等待 Undo 控件时失败。环境为实际 Chromium AudioWorklet 和合成麦克风输入。

| 项目 | 观测 |
|---|---|
| Context | running，44,100 Hz，页面 visible |
| 输入 | generation 1，音轨 live、启用、未静音 |
| 第一次叠录的捕获会话 | Track 1，session 3，请求帧 421761 |
| 共享捕获 Worklet 收到请求 | 422016 帧 |
| 上一个回调结束与下一个回调起点 | 422016 → 422144，中断 128 帧，约 2.90 ms |
| 生产错误 | `input-frame-discontinuity` |
| 失败时轨道 | Track 1 `OVERDUBBING`、`historyBusy=true`，Track 2 `PLAYING` |
| Playwright | Undo 角色等待 5 秒，按键仍显示历史忙碌 |

第一次按 REC 后，测试看到了叠录状态。第一次捕获中断发生在第二次按键前。第二次 REC 的时序与应用回到 PLAY 后重新进入叠录一致。用例在第二次按 REC 后先读到了 PLAY 和已变更的内存 PCM，但失败时已有活跃叠录。测试需要确认第一次编辑已收到 PCM，不应把瞬时播放状态当作提交成功。Undo 可用性继续以终止确认和相应补丁均完成为准。

本次共享捕获 Worklet 的 Git blob 为 `d5ab1f821db02c6ffbf0f1ddf31952b5074f7a0c`，与审计基线 `0da6750` 相同。历史回归也曾记录 [共享捕获时间线中断](rc505-progress-20261028.md)。本次没有输入掉线或设备切换的证据。启动顺序是先预约共享捕获，然后建立专用叠录 Worklet。Worklet 模块已在 Browser 输出初始化预载。现有证据无法区分新节点接入的影响和 Chromium/本机音频回调调度，因此保留缺帧检测，不能据此修改回调帧序或放宽验收。

原始证据为 r5 Playwright 跟踪归档 `e2e-final-r5-artifacts/browser-musician-project-f-f1c78-X-save-the-complete-project/trace.zip`，SHA-256 为 `a57624f991cf6a3f60b58273e95198061fb66b9583494edd0fba0421f3a0d67f`。运行失败状态附件为 `live-state-at-failure.json`，SHA-1 为 `c8cfdfb2f65e63a222d5cf791525d15959bee18a`。
