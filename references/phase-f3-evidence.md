# F3 · 混剪调色验收

## 输入与复现

按 [Phase A](phase-a-baseline/README.md) 恢复 P0 到仓库外的 `$work/p0`。本次 41 项文件的 SHA-256 和字节数同时与 [冻结清单](phase-a-baseline/frozen-inputs.json)及原归档 `media.json` 一致；解包得到 780 个 JPEG，冻结序列摘要为 `c7623918cbbc68641fcc9bd7b8a9a761c3a049e857715f4a751ce42d440cbe72`。按 [F0](../tests/fixtures/grading-f0/README.md) 在 `$work/f0` 生成色卡交付包和输入清单。不调用付费 TTS，不下载替代媒体。

在仓库根、已安装 Remotion/Chromium、Noto CJK、FFmpeg、jq 及 Python 的 Pillow / NumPy 的环境运行：

```sh
bash references/phase-f3-run.sh "$work" prepare
bash references/phase-f3-run.sh "$work" handoff
for mode in off on; do
  bash references/phase-f3-run.sh "$work" preview "$mode"
  bash references/phase-f3-run.sh "$work" portrait-preview "$mode"
  bash references/phase-f3-run.sh "$work" render "$mode"
done
node references/phase-f3-frames.mjs "$work" "$work/evidence-view"
python3 references/phase-f3-measure.py "$work" --evidence "$work/evidence-view"
```

正式关态 V4 manifest SHA-256 为 `b79c3c0a905a27637c6936575ebe15d30e0b9f34339b3262af071b06a6e91a91`；F0 为 `0faad5d0f27b611ecb34c71b9f10d25dff722a9d911665c6f3ea81ee977c9e9f`。两份 F3 副本沿用冻结 P0 的 `paper-documentary` 主题，均加同一水印以覆盖该组件。关态不配置 grade；开态使用 [C2](phase-c-acceptance/README.md#c2主题与轻量调色隔离) 的项目 `archival-warm`，以及月面照片素材 `archival-clean` / `exposure: 0.05`。未加 FilmLook、未改既有项目、渲染后端或 v1 schema。两幅均为 30 fps / 1191 帧；画幅内去掉 grade 后整条时间线相同。竖幅 preview 使用变体编译已适配的叠层位置和旁白时序，不改最终渲染切版；测量脚本核对 preview 与竖幅成片时间线。CLI 的本地前置批准记录仅为机械复现，不代表人工批准。

## 证据范围

- `evidence-view/{16x9,9x16}/per-source-color-chart.png`：F0 的 P3→sRGB→陡表数值控制及两项实际素材（NASA 发射实拍和月面照片）的同帧关/开对照。F0 色块是已知 RGB 的测试卡，档案素材的 ROI 是画面取样，不是已知颜色参考。
- `evidence-view/{16x9,9x16}/adjacent-shots.png`：每个切口前一帧及后一帧，关/开并列。
- `evidence-view/{16x9,9x16}/pixel-diff.png`：4 倍绝对 RGB 差。无媒体帧比较全合成无损 PNG；同一媒体帧另以相同透明底片隔离 UI，保留字幕、来源条、图卡及水印。半透明 UI 下可见的媒体像素会在合成画面中变化；不要求其混合后的像素值等于关态。
- `evidence-view/results.json`：F0 色块、真实素材 ROI 的 PNG/JPEG/MP4 比较、像素差、预览对比度与 QC 结果。视频在 `{off,on}/out/p0-documentary{,.9x16}.mp4`；对比度原报告在 `{off,on,off-preview-9x16,on-preview-9x16}/out/qc/contrast.json`，QC 原报告在 `{off,on}/plan/review{,.9x16}.json`。旧截图及其差分保留在 `evidence/`。

## 机械实测

Ubuntu 22.04.5 x86_64、Node v24.22.3、Remotion 4.0.541、系统 FFmpeg 4.4.2；Fontconfig 匹配 Noto Sans CJK SC。F0 双幅 12 项色卡 ROI 逐块符合冻结 RGB；实拍与照片在双幅 f268、f555 均有媒体像素变化（最大通道差分别为横幅 17/21、竖幅 14/21）。

| 画幅 | 关 / 开最低报告大字对比度（门槛 3:1） | 普通字（门槛 4.5:1） |
| --- | --- | --- |
| 16:9 | 4.41:1 / 4.41:1 | 报告未单列普通字最小值 |
| 9:16 | 4.17:1 / 4.17:1 | 报告未单列普通字最小值 |

四份 preview 报告均通过，没有对比度失败；每份 20 个采样帧、22 项覆盖记录。现有报告按场景与文字种类只保留最差项，并对每个样本应用适用门槛；报告未单列普通字最小值不代表没有普通字样本，也不代表全片逐帧通过。竖幅发射素材仍有裁切/放大提示。

四份 `onevideo qc` 均为 PASS，与对应时间线绑定；每份留 5 张审阅帧，人工听感项为 `not_checked`。同画幅的关/开 MP4 音频包字节哈希一致：

| 画幅 | 关态视频 SHA-256 | 开态视频 SHA-256 | 配对音频包 SHA-256 |
| --- | --- | --- | --- |
| 16:9 | `4997ff06b97453475d754e737b57b61a5863c987d864df9e7a6c21933489a9e8` | `74bb8385f93a387f8d39a9cdb97eb43abffe56dd1c9e3113d420631b1057e643` | `b3976cd71039cda3fd0e3c94eee907ac92db31325378ea40b1465652a9b756a5` |
| 9:16 | `485751245ac037685edc3ef9b75a0d6066fae64e2e1e6e84f71159f755479bc2` | `12303c9e079e89135478f134550fd287c3dcd0b915955e61bb256576563e2977` | `1235f4495666812453c597cd28bd85e94f32ffaa0e9c06fb8905d1daa170dc3c` |

两幅实拍与照片同帧全图的 RGB 平均绝对误差：PNG 对 JPEG 为 0.737–2.290 码值，PNG 对 MP4 为 1.481–2.201 码值。各 ROI 的实测值见 `results.json`（本次 SHA-256：`3d88cb6c680659c08b306e94214067732a59bf9326ab588be3687c8fba42a21f`）；这是编码差异记录，不作 UI 字节相等判定。

### 水印抓帧诊断

默认抓帧的竖幅 f268、f989 原始隔离 UI 差分别为 56/51 个 RGB 字节（最大通道差 6/5）；在圆角徽章的最外轮廓，例如 f268 的 y=61、106 和最右 x=1030，不在文字笔画。f989 在相同关态输入的重复抓帧中也有 51 个字节差，且该帧无媒体；f268 使用固定透明底片。因此不能归因于不同帧的媒体、媒体透过玻璃底或调色开关。Remotion 的 still 路径在请求截图前已等待目标帧及字体，且不使用共享内存截图。

以同一时间线、采样帧、字体和 Chromium 比较截图路径：默认 `Page.captureScreenshot(fromSurface: true)` 的四个独立竖幅批次在 f268、f555 仍有 56/55 个 RGB 字节差。禁用 GPU/合成 GPU 并要求绘制前完成合成阶段仍留下同类差异。切换到 Remotion 的视图截图路径后，四个独立批次的五个隔离帧均逐字节相等。这一开关同时使用 `fromSurface: false` 和显式视口度量，不能分别归因于其中之一。可将波动定位在默认截图配置下的圆角玻璃徽章边缘，未定位 Chromium 内部的栅格器或调度原因。

`phase-f3-frames.mjs` 仅为证据抓帧子进程启用 Remotion 的 `DISABLE_FROM_SURFACE=1`，不改组件、浏览器字体、MP4 渲染或产品默认。每幅画面各跑原始批次及两个独立重复批次；逐字节比较隔离 UI 及无媒体全合成帧。保留未经掩膜、裁剪或容差过滤的原始差分。

**UI 严格逐字节门通过。** 两幅各 5 帧隔离 UI、各 3 帧无媒体全合成画面，关／开共 16 组；每种模式分别与两次重抓帧作 64 组对照。80 组均为零 RGB 字节差，实拍与照片的全合成帧则保留预期的调色差异。

## 未验收

- [ ] 人工观看双幅关/开成片，签验肤色、档案真实性、黑白层次、镜头衔接及 UI。
- [ ] 真实硬件 GPU、实际设备。
