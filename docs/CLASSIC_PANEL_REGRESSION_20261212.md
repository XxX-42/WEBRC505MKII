# Classic 面板合并与交互回归

第一轮集成提交为 `5382ff8`。第二轮整合 55 个 FX 变体的 Play 页缩写。已知说明书示例与工程缩写在 [显示映射](../src/ui/rc505/Rc505FxPlayDisplay.ts) 中分开标记。

| 复现条件 | 修复与验证 |
|---|---|
| 键盘操作后用鼠标点 UNDO，仍出现焦点外圈 | 面板按输入方式区分焦点，Tab 仍有中性提示。FX Bank 蓝灯保持独立。 |
| 提示换行使按钮上移约 51 px，只固定缩放仍偏移 12 px | 以实际窗口、面板尺寸和手动缩放重新定位。[压力测试](../tests/e2e/classic-button-stress.spec.ts) 断言按钮矩形不变，记录节点替换、禁用与旁路灯闪灭。 |
| 单轨录音、ALL、BPM 待确认期间其他轨灯灭 | 操作锁和可显示的已确认状态分离。[跨轨回归](../tests/unit/native-track-strip-capabilities.spec.ts) 覆盖等待及真断线。 |
| 节奏、FX 回读和设备编辑单次失败清空五轨 | 保留最后可信状态，独立轮询确认失联。[错误隔离测试](../tests/unit/native-stop-feedback.spec.ts) 也验证全空轨连按 ALL 不发请求。单轨仍遵循现有批操作保护，多轨不得退回逐轨请求。 |
| 旋钮拖至端点后反转不跟手、回读滞后、切槽误写、小数取整 | 分离手势目标与回执，Memory 预览后松手提交，旧目标取消。见[硬件旋钮](../tests/unit/hardware-knob-live-value.spec.ts)、[中央旋钮](../tests/unit/classic-center-knobs.spec.ts)、[两侧大旋钮](../tests/unit/classic-fx-macro-drag.spec.ts)与[编辑字段](../tests/unit/live-fx-editor-fields.spec.ts)。 |

## 本轮证据

- 类型检查、Vite 生产构建通过。17 个相关单测文件共 247 项通过。
- 按键、双指、长按取消、接线、电源、Play、FX 及 Native LEVEL 共 29 项 Playwright 用例一次通过，零重试。追加空轨 ALL 保护后单独复测 [Native LEVEL](../tests/e2e/native-classic-level-gesture.spec.ts) 与 [ALL 批操作恢复](../tests/e2e/native-all-transport-recovery.spec.ts)，2 项通过。两组有重叠。
- [隔离宿主拖动测试](../bench/native-fx-knob-drag.mjs) 对 INPUT 和 TRACK 的 BEND、TIME、PRE DELAY、GATE TIME 均在松手前收到 3 次回执。
- 5192 连接正在运行的 Native 宿主。实际点击 UNDO、翻至两组 FX，TRACK FX 四列显示 LPF。使用旁路中的 INPUT B RADIO 验证键盘连续调节 50 → 54 → 50。恢复原参数表后，28 槽类型、旁路和参数与测试前一致，宿主实例未变化。操作修订号正常递增。未在用户音频上执行清轨压力测试或听感评估。
