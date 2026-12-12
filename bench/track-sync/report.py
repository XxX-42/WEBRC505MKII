"""Render retained summary and scope without filtering outliers."""
import json, pathlib
here=pathlib.Path(__file__).resolve().parent
lines=["# 五轨 Native 回调对照", "",
"同一机器使用 MSVC x64 Release 串行构建。A 为 3dde6092，B 为测试时工作区副本。48 kHz 立体声，48 帧预算 1000 μs，128 帧预算 2666.67 μs。按 ABBA 顺序测试，各进程先预热 512 次，再计 5000 次。相同版本两轮合并，按原始耗时排序取分位数，不剔除离群值。", "",
"稳定播放为五轨播放。叠录调参为前四轨播放、第五轨叠录，每块切换五轨 PAN。变速组在叠录调参上增加前四轨 XFADE，每 64 块切换半速与倍速，每 8 块递交 122 至 124 BPM 模拟 MIDI 速度。旧版本没有此功能，变速组只跑新版两次。", "",
"测量范围为 NativeAudioCore::audioCallback 入口至返回。操作提交与结果检查在计时外，音频回调内含参数执行。没有启用额外 FX、设备驱动、节奏声音或实际 MIDI 输入输出。超时包含操作系统调度影响。未测物理掉音。", ""]
for path in sorted((here/"results").glob("*/summary.json"),key=lambda p:p.stat().st_mtime):
    meta=json.loads((path.parent/"metadata.json").read_text())
    stats=json.loads(path.read_text())
    busy=str(meta["systemBusyPct"])+"%" if "systemBusyPct" in meta else "未记录"
    live,current,base=meta["sourceDigestsLiveCurrentBase"]
    same="一致" if live==current and meta["afterDigestsLiveCurrentBase"]==[live,current,base] else "有差异，请查 metadata.json"
    lines.extend([f"## {path.parent.name}", "",f'{meta["time"]}，全机 CPU 忙碌比例 {busy}。B 版摘要前 12 位为 `{current[:12]}`，与工作区测试前后核对{same}。',"",
        "| 帧 | 工况 | 版本 | P50 μs | P99 μs | P99.9 μs | 最大 μs | 超预算 / 回调 |",
        "|---:|:---|:---|---:|---:|---:|---:|---:|"])
    for r in stats:
        label={"steady":"稳定播放","pan_dub":"叠录调参","speed":"变速"}[r["mode"]]
        version={"base":"A","current":"B"}[r["version"]]
        lines.append(f'| {r["frames"]} | {label} | {version} | {r["p50us"]:.1f} | {r["p99us"]:.1f} | {r["p999us"]:.1f} | {r["maxus"]:.1f} | {r["over"]}/{r["samples"]} |')
    counts={k:sum(r[k] for r in stats) for k in ["nonfinite","silentBlocks","newCalls","queueOverflow","queueUnderflow","controlReject"]}
    matched=all(r["hashMatched"] for r in stats)
    lines.extend(["",f'共 {sum(r["samples"] for r in stats)} 次回调。输出哈希核对{"一致" if matched else "有差异"}。非有限采样 {counts["nonfinite"]}，整块静音 {counts["silentBlocks"]}，new/new[] 调用 {counts["newCalls"]}，音频队列溢出 {counts["queueOverflow"]}，欠载 {counts["queueUnderflow"]}，控制拒绝 {counts["controlReject"]}。',""])
(here/"comparison.md").write_text("\n".join(lines),encoding="utf-8")
