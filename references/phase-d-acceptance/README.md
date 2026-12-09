# Phase D｜9:16 构图与双画幅交付证据

对照源码：`f92ac9031a9aec2cbc85099b35a77fc150a4c473`（`origin/main`）和本 PR。环境：Ubuntu 22.04、Node 24.22.3、Remotion 4.0.541、Chromium 158.0.8127.2、Noto Sans CJK SC 131334。本记录是机器验收和静帧检查，**不是**人工连续观看或发布批准。

## D1｜双线折线图

[浏览器探针](../../tests/probe.test.mjs)使用同 x、近 y、交叉的两条线、12 个日期、长中英系列名和 cue 标注。修复前第 63 帧两个端点标签重叠；标注尚未开场时就隐藏了同点端点值。竖版按标注顺序、系列顺序排同一组框，预留坐标轴区域，必要时用有同色系列值和编号注释的折行图例；图线、点、cue 不动。

- 9:16 检查第 63/89/97/122/170 帧：交叉、标注前、露出时及保持；第 302 帧：较长标注触发折行图例。探针比较标签与同帧文本的实际浏览器框。
- 同输入以 **1920×1080** 渲染第 63/89/97/122/170 帧，修复前后五张 PNG 逐字节相同。
- 对照图和原图：`~/phase-d-evidence/chart-comparison.png`（上排旧版，下排新版）、`chart-before/`、`chart-final/`、`wide-exact-base/`、`wide-exact-current/`。第 63/97/170 帧静帧核对了字号、值和同色引线；第 302 帧核对了图例文本和点编号。

## D2｜冻结 P0 与竖屏门禁

- 按 [Phase A 步骤](../phase-a-baseline/README.md#a1恢复与复跑)恢复 41/41 项，核验字节数和 SHA-256。解包后 780 张 JPEG 的序列摘要为 `c7623918cbbc68641fcc9bd7b8a9a761c3a049e857715f4a751ce42d440cbe72`。
- 重新运行 `node template/render-regression.mjs --p0-portrait "$HOME/phase-d-evidence/p0-restored" --artifacts "$HOME/phase-d-evidence/p0-regression"`：`launch` 366、`bootprint` 658、`dates` 1130 均为 **∞ dB**，四个来源条/注释条坐标逐项与基线一致，[原始数值摘录](delivery-evidence.json)保留 38 dB 门槛。
- [浏览器探针](../../tests/probe.test.mjs)用同一图片对照横版 focus 和竖版 focus，并升高竖版手写字幕，检查锁定同一细节、圈与细节对齐、标记说明移到字幕上方。旧的竖版百分比尺寸让 Rough Notation 的测量盒塌陷；竖版现传投影框的实际尺寸，横版像素路径不动。已有同套探针覆盖实拍 sharp inset。静帧对照见 `~/phase-d-evidence/focus-final/` 的 `portrait-raised-before.png`、`portrait-raised.png`、`portrait.png`、`wide.png`。
- [Tableau 回归](../../tests/tableau.test.mjs)覆盖手写机位 reframe、灯锚点、主体按切点进出画和故意裁半的负例；仍由原 framing gate 报告，未改门槛。来源条仍走 [布局门禁](../../tests/gates.test.mjs)。
- 另运行 Postman 回归：Devin 浏览器字体配置启用时，main 与本分支同分低于门槛；使用空的 `XDG_CONFIG_HOME` 隔离 VM 的 `61-devin-browsers.conf` 后，横版两帧 45.70/46.81 dB，竖版全帧及区域均 ∞ dB（门槛均 38 dB），保留原基线。P0 回归仍用原字体配置，两条运行记录分别为 `postman-ci-font.log` 和 `p0-regression.log`。

## D3｜双画幅交付（自动与静帧部分）

以冻结的 P0 横版为对照，复用缓存 WAV，通过 `onevideo render --aspect 9:16 --out "$HOME/phase-d-evidence/p0-portrait.mp4"` 生成竖版。未调用 TTS 或付费 provider。两个实际 MP4 都是 1,191 帧、30 fps，各自 QC bounds 绑定不同的切版音频快照；五个逐镜 WAV 和请求指纹逐项一致，**不是**说时序或混音 stem 逐字节相同。对照用源工程的 storyboard、timings、timeline、五份 WAV、横版 MP4 在竖版前后均通过 SHA-256 检查。

- 双版 `validate --need-timings` 均 0 错误；源工程上也以 `withAspect` 调用同一 `checkProject`，确认真实变体仅有四项 refit 布局提示。两份 `preview --at 0.3,0.85` 对比度通过；查看联系表中的片头、发射实拍、靴印档案、章节、4/8 天图表、字幕和 NASA 来源条。因为 `preview` 不接 `--aspect`，用隔离副本加载竖版时序和已 refit 的 overlay 坐标；该副本编译的时间线与实际变体逐字节相同。
- 用现有 `toSrt/toVtt` 从各自 timeline 导出：两版均为 14 条，导出逐项与各自已编译字幕一致、均落在所属镜头时域。横版首条发射字幕 4.267–6.647 s，保留手写 `y=0.85`；竖版同条 4.417–6.337 s，在独立安全带显示。两套 SRT/VTT 的 SHA-256 不同，见 [交付摘要](delivery-evidence.json)。
- Focus 和双线图用独立夹具；P0 原片不含 `documentary-verify`。另用 [C3 的 split 构建步骤](../phase-c-acceptance/c3/build.mjs)在隔离副本中按采样点切分冻结 `dates.wav`，不合成配音，检查 `documentary-verify-reveal` 和 `documentary-verify` 的两种构图。两个切版的 `checkProject` 均为 0 错误；第 1016 帧的 4/8 天数值和字幕清楚，第 1191 帧的口径卡由横版并排变为竖版堆叠，NASA 来源条仍在卡片下方。静帧存于 `~/phase-d-evidence/d3-recipes/{16x9,9x16}/{dates,dates-verify}.png`；不计入上面两份 P0 MP4 的证据。
- 未接受为发布通过的告警：冻结版素材密度低、`dates` 长停留；横版 `bootprint` 语速；竖版警告发射实拍 cover 放大和缓存复制后缺独立校音 sidecar。保持原阈值，未重新合成或用假转写补齐。
- 证据目录 `~/phase-d-evidence`：`p0-preview-{wide,tall}/out/qc/preview-01.jpg` 及对应 `contrast.json`、`p0-{16x9,9x16}.{srt,vtt}`、`p0-portrait.mp4` 及其 QC bounds 和 PCM stems。未进行手机全屏试播、人工完整观看/试听，D3 继续未勾，归入 E3。
