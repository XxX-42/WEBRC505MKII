# RC-505mkII FX 参数与 LCD 状态图

FX 型号、值域和默认值来自 [参数指南 eng04，第 34–43 页](https://static.roland.com/assets/media/pdf/RC-505mk2_Parameter_eng04_W.pdf#page=34)。FX 组、槽与步进设置，以及 MASTER FX 的 COMP、REVERB、INSERT，记录在 [通用控制表](../../src/audio/fx/official/common-controls.json)。[参数表](../../src/audio/fx/official/parameter-guide.json) 包含 55 个型号或变体、267 条槽参数。

## 按键与返回

```mermaid
flowchart LR
  P["当前 Play 页"]
  B["Bank 选择 · A–D"]
  A["FX 编辑第 1 页 · 最多四列"]
  S["FX 设置 · MODE / SW MODE"]
  N["后续参数页 · 最多四列"]
  C["选中的字段产生参数写入"]
  R["返回原页面上下文"]
  P -->|"按对应组 EDIT"| A
  P -->|"按住 EDIT，再按槽 A–D"| A
  P -->|"长按 EDIT"| B
  A -->|"长按 EDIT"| B
  B -->|"按 A–D 选 Bank"| B
  B -->|"按 EDIT 退出 Bank 层"| R
  A -->|"PAGE ←"| S
  S -->|"PAGE →"| A
  S -->|"EXIT"| R
  A <-->|"PAGE ← / →"| N
  A -->|"转 1–4"| C
  N -->|"转 1–4"| C
  A -->|"EXIT"| R
  N -->|"EXIT"| R
```

## 截图与交互图

- [当前面板 · INPUT FX 默认 LPF](evidence/lpf-default-panel.png)
- [当前面板 · TRACK FX 参数页左侧设置](evidence/track-fx-settings-lcd.png)
- [里程碑交互状态图 · 独立 HTML](evidence/fx-lcd-flow.html)。这是当时的验证快照。下载后可切换效果、路径和页面。
- [里程碑 LCD 旋钮像素叠图](evidence/fx-lcd-dial-pixel-overlay.png)

逐型号、逐路径、逐页的连接和列位置存于 [LCD 参数图](lcd-parameter-map.json)。Bank 层退出后保持进入前的页面。运行 `node scripts/fx/generate-lcd-parameter-map.mjs` 从同一套页面规则重新生成。

## 手册提供的 128×64 画面

| 示例 | 第 1 列 | 第 2 列 | 第 3 列 | 第 4 列 | 原图 |
|---|---|---|---|---|---|
| INPUT FX · LPF | FX TYPE | RATE | DEPTH | RESONANCE | [说明书第 16 页，左图](https://static.roland.com/assets/media/pdf/RC-505mk2_eng04_W.pdf#page=16) |
| TRACK FX · BEAT SCATTER | FX TYPE | TYPE | LENGTH | 空白 | [说明书第 16 页，右图](https://static.roland.com/assets/media/pdf/RC-505mk2_eng04_W.pdf#page=16) |

其余页面沿参数表顺序安排，每页最多四列。图中 `table-order` 表示这一项目约定，`pictured` 表示上述手册画面可直接核对。旧兼容控制放在官方参数页之后的附加页。

STEP SLICER 的 STEP 是 LCD 本地编辑索引。相邻的 STEP LEVEL 写入所选步骤的实际增益（1–16），与两端算法共享同一列映射。参数指南确认每步增益，具体页面位置属于项目约定。

## 算法绑定证据

[空值报告](lcd-null-parameters.json) 记录缺少对应参数入口的项目。槽参数依据当前 Browser 注册表和仓库内的 Native schema 快照，MASTER FX 依据当前 Classic 入口。这里的参数键只表示存在可接入的接口。实际写入回读、PCM 改变和屏幕像素仍需要逐项验收。

## 2026-12-02 验证

- 在 Classic 原位抓取了 LPF 和 BEAT SCATTER 的 128×64 逻辑画面。按坐标比较参数区，前景 IoU 分别从 19.1% 提升到 46.9%、从 12.7% 提升到 42.8%。两张图的页眉和 Bank 字样未纳入计分，BEAT SCATTER 未实现的工厂 TYPE 列也未计分。
- 用 LPF 旋钮 4 验证 `official_resonance` 由 50 改到 51，配置写入对应的 Browser AudioWorklet。Native 的独立仿真桥接从当前源码输出 53 类效果、266 个运行时描述，与仓库快照相符。HTTP 参数／ACK 测试和 6 组 Native 原生 DSP 测试通过。Classic Native 浏览器测试额外验证了按实体布局操作 PHASER 的 DEPTH 旋钮，从宿主收到同值 ACK。
- `node bench/official-fx-virtual-pcm.mjs <report.json>` 在 Chromium 的真实 AudioWorklet 中渲染虚拟输入，验证 46 个变体。另用 `bench/official-fx-pitch-virtual-pcm.mjs` 验证 7 个专用音高变体，用 `bench/official-fx-loop-source-pcm.mjs` 验证 BEAT SHIFT 和 VINYL FLICK 的实际 TrackAudio 读头输出。同一参数重跑一次以估计基线差异。共 55/55 个变体至少有一个官方参数造成可测的 PCM 变化。
- `node bench/official-fx-native-virtual-pcm.mjs <native_catalog_route_tests> <report.json>` 将 48 kHz 双声道虚拟信号注入 Native 生产回调，在运行中写入一个参数并确认 applied revision。55/55 个变体和 106/106 条适用的 Input／Track 路径得到可重复的 PCM 变化。共享 Track 路径通过实际已录循环和 Track FX gate 验证，BEAT SHIFT 与 VINYL FLICK 使用源读头。三次渲染使用同一初始状态及输入，同值复测差为零。
- HRM AUTO (M) 在已运行的音频时钟上完成复测。配置目标改为在实际渲染帧生成，消除了启动时使用第 0 帧时间戳的错误。`D.LEVEL` 和实际 MIDI 和声的 `HRM LEVEL` 在 0/100 对比中 RMS 差分别为 0.15813 和 0.08488，两组同值复测 RMS 差均为 0，没有调度错误。
- STEP SLICER 在 Browser 和 Native 仿真桥接均使用旋钮 1 选择第 2 步，再用旋钮 2 将该步音量从 100 改为 99。Browser AudioWorklet 收到第 2 步的配置，Native 桥接确认相同值；第 1 步保持原值。
- Native DELAY 的 LOW CUT 从 FLAT 转一格进入 20 Hz，再转回 FLAT。仿真桥接分别确认 20 和 -1000。Classic 旋钮跨越模式与数值段时按有效档位走。
- Native 的 HRM AUTO (M) 和 VOCODER 将旧编辑器的 `mix` 转成宿主接收的 `mix_percent`，保留 0–100 数值及其余参数。修复前两个效果在换型时被宿主拒绝。
- Native 宿主接受写入后，以已知的请求版本继续等待回调确认。迟到的旧状态读回保持当前等待状态，下一次读到同版本、同参数且已应用时再确认。乱序回归测试确认期间只有一次写入。
- 最终 Classic 验收对 Browser 和 Native 分别逐一操作 106 条适用路径的 LCD 旋钮。每条路径至少一个官方参数通过运行时读回，Native 全部获得宿主确认。交互状态图嵌入 192 张原位 LCD 截图，并逐页验证正反翻页和 EXIT 返回。
- Browser 的 106 条 Classic 路径均通过对应面板旋钮读回有效参数。BEAT SHIFT 和 VINYL FLICK 接入共享 Track FX A 上已有的循环读头。TAPE ECHO 与 ROLL 对旧配置显示 LEGACY，只有主动选 VARIANT 1 或 2 才切到官方参数表。
- 本轮修整 FX 图形的转轮轮廓、端点和标签基线。按原位 Canvas 的逻辑采样中心比较，LPF 参数区重合率从 50.15% 到 68.51%，旋钮图形从 74.11% 到 94.32%。BEAT SCATTER 参数区从 46.93% 到 61.15%，旋钮图形从 74.04% 到 91.42%。统计排除两个页眉和 BEAT SCATTER 尚未实现的 TYPE 列。
- 当前的 11 条槽参数空值和 3 条 MASTER FX 空值保留在报告中。空值与已有入口但本轮未取得 PCM 响应的参数分开记录。
