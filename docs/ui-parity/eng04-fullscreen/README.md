# 5192 · RC-505mkII LCD 整屏对照

[说明书 eng04](https://static.roland.com/assets/media/pdf/RC-505mk2_eng04_W.pdf) · [状态图和页码](../lcd-manual-flow.eng04.json) · [测量结果](metrics.json) · [隔离场景](../../../tests/fixtures/rc505-eng04-screens.json) · [逐点测试](../../../tests/unit/Rc505Eng04Screens.spec.ts)

## 先看端子

![原页面、无输入和接入 USB 的实际页面](input-strips.png)

Play 按 ENTER 首先进入四路输入。没有独立输入回读也保留 MIC1、MIC2、INST1、INST2 和推子。没有可用增益时按图 240 的 100、100、90、90 定位，其余条带缺值时按 100 定位。这些是显示参考位置，不写入音频。电平无数据画零，MUTE 必须有该通道的静音回读。USB 混合输入和通用 AUDIO 输入的电平及静音在[音频设置](usb-meter.png)里。不要把混音指派给 MIC1。

## 读图

五列依次为说明书原图、旧渲染器叠图、同状态新版叠图、5192 Native 运行图、Native 运行叠图。红色为仅说明书有，青色为仅软件有，白色为重合。下方叠图统一换成二值点阵方便辨认。比较覆盖每屏 8,192 点，包括标题、箭头、空白区、标签和底行，无裁剪、位移搜索或掩膜。

- 由状态图指定的 eng04 PDF 校验 SHA-256，按 PDF 对象号读取 34 张独立原图。用每点一字节的 0/1 数据计算摘要。旧渲染器为 3dde609，同状态差异共 5,920 点，7 张一致。旧版不支持复位确认，516 采用原来的禁用页。
- 同状态验收在隔离的 Chrome 中导航，给 5192 渲染器提供对应的示例参数、轨道、指示灯、开关、箭头与电平数据。未给生产页面注入原图。用五种帧缓冲分别验证每个点块，并在 1920×1080 下对页面投影取每个原生点的中心，亮度阈值 144。34 张原位截图及五档共 170 组 Canvas 采样均为零差异。这只检验显示能力。
- Native 运行组只放行宿主读取，未替换页面数据。34 次实际页面对照中 8 次逐点相同，26 次有差异，共 15,481 点。实际状态包含空轨、软件工程未绑定、实时推子和效果，无法将这些差异全部解释为几何误差。两次 MEMORY NUMBER 记录同一运行页面，对应两幅不同的原图。Browser 未替换状态的前后差异分别为 18,833 和 14,557 点。
- 原图没有覆盖所有可达子页，额外记录 [MENU 第 2 页和第 5 轨](no-reference.png)，这两页不计入像素通过数。SETUP 等没有提供者的字段继续显示不可用。上锁和幻象电源标志没有回读时不亮。实际 BOUNCE 保持五轨，图 396 的第六个开关只用于原图对照。实际恢复出厂仍禁用。FX 参数页保留通往公共页的左箭头。根菜单单行标签按本轮指定的说明书底行定位，与部分视频的第一行定位有区别。

## 逐页结果

| PDF 对象 | 页 | 状态 | 旧版差异点 | 同状态差异点 | Native 实际差异点 |
|---|---:|---|---:|---:|---:|
| 216 | 8 | MEMORY NUMBER | 171 | 0 | 171 |
| 298 | 9 | MEMORY NUMBER · memory selection example | 136 | 0 | 136 |
| 220 | 8 | TRACK STATUS | 171 | 0 | 1475 |
| 272 | 8 | LOOP TRACKS | 171 | 0 | 914 |
| 276 | 8 | LOOP STATUS | 171 | 0 | 936 |
| 280 | 8 | LOOP LEVEL | 279 | 0 | 1386 |
| 284 | 8 | INPUT FX | 171 | 0 | 1278 |
| 224 | 8 | TRACK FX | 171 | 0 | 1241 |
| 240 | 8 | MIXER · inputs | 0 | 0 | 833 |
| 252 | 8 | MIXER · tracks 1–4 | 0 | 0 | 643 |
| 244 | 8 | MIXER · outputs | 0 | 0 | 704 |
| 248 | 8 | MIXER · master | 0 | 0 | 521 |
| 355 | 11 | TEMPO prompt | 257 | 0 | 136 |
| 424 | 15 | RHYTHM · pattern | 48 | 0 | 162 |
| 428 | 15 | RHYTHM · beat / triggers | 47 | 0 | 695 |
| 367 | 12 | WRITE · choose WRITE or CLEAR | 70 | 0 | 0 |
| 371 | 12 | WRITE · destination | 0 | 0 | 0 |
| 375 | 12 | CLEAR · destination | 0 | 0 | 0 |
| 384 | 13 | LOOP · first categories | 254 | 0 | 0 |
| 388 | 13 | LOOP · second categories | 327 | 0 | 0 |
| 392 | 13 | REC · action / quantize / auto rec | 431 | 0 | 183 |
| 396 | 13 | REC · bounce | 194 | 0 | 219 |
| 410 | 14 | TRACK · reverse / 1shot / pan / level | 128 | 0 | 91 |
| 414 | 14 | TRACK · start/stop/dub/FX | 287 | 0 | 489 |
| 544 | 11 | INPUT FX editor · LPF example | 108 | 0 | 492 |
| 546 | 11 | TRACK FX editor · Beat Scatter example | 170 | 0 | 607 |
| 533 | 7 | MENU · INPUT / OUTPUT / MIXER | 299 | 0 | 0 |
| 446 | 17 | MENU · SETUP / FACTORY RESET | 203 | 0 | 0 |
| 165 | 7 | INPUT · SETUP / EQ / DYNAMICS | 53 | 0 | 0 |
| 169 | 7 | INPUT: SETUP · phantom power / gain | 395 | 0 | 415 |
| 450 | 17 | SETUP · contrast / display / indicator / knob mode | 11 | 0 | 739 |
| 454 | 17 | SETUP · auto off / Memory extent | 0 | 0 | 424 |
| 472 | 19 | USB · storage / audio / routing | 46 | 0 | 461 |
| 516 | 24 | FACTORY RESET · scope | 1151 | 0 | 130 |

## Play

![Play](play.png)

## MIXER

![MIXER](mixer.png)

## TEMPO、RHYTHM、WRITE 和 CLEAR

![TEMPO、RHYTHM、WRITE 和 CLEAR](tempo-rhythm-write.png)

## LOOP、REC、TRACK 和 FX

![LOOP、REC、TRACK 和 FX](loop-track-fx.png)

## MENU、INPUT、SETUP、USB 和复位

![MENU、INPUT、SETUP、USB 和复位](menu-setup.png)
