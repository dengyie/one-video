# QC 阈值

## 分镜和预览门禁

- `onevideo validate` 和时间轴编译检查 `slideshow_risk`。评分为 0–5，五项等权，均分 **≥ 4.0** 阻断：分镜类型／布局重复、装饰性视觉、缺少能推进画面的运动、缺少镜头／揭示意图、以文字代替视觉信息。连续设备镜头和继承画布／场景不重复计数。装饰性动效、静止镜头关键帧、未被画面引用的 cue 不算有效推进。原有的静态场景占比门禁仍然生效。
- `onevideo preview` 在每个预览静帧检查字幕、标题和可测量的场景文字，并写出 `out/qc/contrast.json`：按场景列出采样数、最差字幕／文字和失败明细，带原始帧号及静帧路径。普通文字要求 **4.5:1**；大字（≥ 24 CSS px，或 ≥ 18.67 CSS px 且字重 ≥ 700）要求 **3:1**。浏览器记录文字范围和样式，另渲染一张仅隐去文字墨迹的同帧 PNG，保留底板、渐变和素材；以区域背景上对比度的第 10 百分位判定，不将抗锯齿边缘当作文字颜色。命中失败会保留预览图和报告，但不生成可审批的预览。
- 这是静帧抽样，不是完整的 WCAG 合规结论。默认时间点和贴纸探针之外，每场最多补 4 帧；`evidence.coverage` 区分已测、超出预算、无稳定帧、预期有字幕但探针未检测到。淡入淡出、图像／视频内嵌文字仍要人工看。可用 `onevideo preview --at 0.2,0.5,0.85` 检查不同时间点。

## 渲染回归

- `npm test` 会扫描 `template/src` 的远程 URL、常见网络 API、`Date.now()` 和无种子的 `Math.random()`。渲染使用已落盘的素材、帧时钟和有种子的随机数。静态检查不追踪动态 URL 或第三方包。
- 有 Remotion、Chromium 和 Noto CJK 的机器可用 `ONEVIDEO_RENDER_REGRESSION=1 node --test tests/render-regression.test.mjs` 检查 Postman 的两张静帧及一张竖幅夹具，并验证 Chromium 请求隔离。全图及竖幅文字区域的 RGB PSNR 至少 **38 dB**；默认测试不启动浏览器。比较时保持浏览器、字体及渲染配置一致。
- 有意更改画面时，先核对预期差异，再用 `node template/render-regression.mjs --write` 重建 `tests/fixtures/postman-stills/`。不要仅为恢复通过而更新基线。

## 成片 QC

`onevideo qc` 检查渲染出的 mp4，主片结果写入 `plan/review.json`，默认审查图放在 `out/qc/frames/`，黑段或冻结命中的画面证据在 `out/qc/findings/`。项目可在 `onevideo.json` 的 `qc` 里覆盖任意阈值（深合并）。

| 检查 | 默认阈值 | fail / warn |
|---|---|---|
| video-codec | h264 | 其他编码 warn |
| resolution / fps | 与 timeline 一致 | 不一致 fail |
| audio-codec | aac | 其他编码 warn |
| duration | 与 timeline 相差 ≤0.5s | 超出 fail |
| loudness | −16 LUFS ±2 | 超出 2 LU warn，超出 4 LU fail |
| true-peak | ≤ −1 dBTP | 超出 warn |
| silence-in-narration | 静音段 > 1.2s，阈值 −45 dB | 落在旁白区间内 fail（掉句） |
| dead-air | 同上 | 落在旁白区间外 warn |
| black-frames | 平均亮度 < 10，持续 > 0.6s | 片中出现时，有实测叠加层位置则 fail；无实测数据则仅 warn，保留报告和证据，不因此阻断发布（首尾 0.5s 不算） |
| frozen-segments | 与 1s 前的帧差 < 0.6，持续 > 8s | warn |
| static-ratio | 静止采样占比 ≤ 45% | 超出 warn |

## 实现要点

- 帧分析把视频缩到 64×36 灰度，按 `sampleFps`（默认 2）抽样。帧差比较的是**当前帧与 `frozen.window` 秒之前的那一帧**，而不是相邻帧，所以缓慢但持续的运动也算运动，和人眼的感受一致。
- 响度用 ffmpeg 的 `loudnorm` 测量。旁白在 TTS 阶段已统一归一化到 `tts.loudness`（默认 −16 LUFS），背景音乐只会让整体响度再高约 0.3–0.5 LU。
- Remotion 自带的 ffmpeg 缺少 `fps`、`select` 等滤镜，所以抽帧和帧分析在 JS 里做（`decodeGrayPng`）。

## 通过之后

verdict 为 PASS 也要**逐张看完** `out/qc/frames/`（每个场景在 60% 处截一帧），重点看：

1. 文字有没有溢出、重叠，或压到字幕带。
2. 图表的数字和旁白是否一致，单位、精度是否统一。
3. 片尾来源是否完整。

确认后执行 `onevideo approve review`。publish 会拒绝 verdict 为 FAIL 的版本。

## 调整阈值的原则

只有当内容本身合理时才放宽阈值。例如纪录片里刻意的长镜头，可以把 `frozen.maxRun` 调到 12。不要为了让 QC 变绿而调阈值，应该先修画面或音频。

## 冻结基准与盲评

见 [样例、许可与执行步骤](../benchmarks/README.md)。CI 的 `npm test` 按 [已标注坏例](../benchmarks/known-bad.json) 核对实际 detector 和 finding；覆盖状态与实际成片结果不同。条件不满足（例如缺失声音分轨、精确版本、画面证据或人审）时，审片包报 `not_covered`，不算通过。

基准阈值不改变生产门禁。字幕宽度与冻结样例可被现有 warning 捕捉；静止是否有意仍需人审。基准专用的对白代理只在同一有声窗口内测量混音增益后的声轨：BGM/SFX 合轨 RMS 比旁白高至少 12 dB 时给出故障命中，不能据此证明实际可懂度。镜头参考只比较该范围内标注的批准 ID 与观察到的 ID，不替代事实与画面支持关系的判断。
