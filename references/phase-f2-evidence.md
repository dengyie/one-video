# F2 · 输出后端与对比度证据

## 复现

在仓库根目录按 [F0 README](../tests/fixtures/grading-f0/README.md) 生成 V4 双幅交付包。下列命令复现 [F2 浏览器用例](../tests/fixtures/grading-f2.mjs)，可同时用同一份 V4 manifest 核对关态实帧：

```sh
ONEVIDEO_F2_STILLS="$HOME/one-video-grading-f2" \
ONEVIDEO_F2_F0_HANDOFF="$project/out/video-handoff/v1-<sha256>/manifest.json" \
ONEVIDEO_RENDER_REGRESSION=1 \
  node --test --test-name-pattern='^F2' tests/render-regression.test.mjs
```

保存生成的 PNG、`f2-backends.json`（逐帧哈希、色卡 ROI、错误与指标）及 `f2-scrims.json`（逐字框亮度与对比度）。本次 F0 V4 manifest SHA-256 为 `25ecc1b29e2fd0477ff2a581da93afda8c04bb71bf2c8a13141cd0f4c062b383`。

## 后端（机械）

Linux x64，Node v24.22.3，Remotion 4.0.541，Chromium 158.0.8127.2。用 F0 同帧 6 的 12 个色卡/肤色 ROI，输出 320×180 与 1080×1920。NASA 照片与景深镜头（18、30 帧）是 F0 未选用调色的对照；各后端的编译数据中它们的素材与场景未变。

| 模式 | 实测行为 |
| --- | --- |
| 缺省 CPU | v1 时间线不写 `colorBackend`；P3→sRGB→陡表的色卡逐块等于 F0 CPU RGB8，重复 PNG 解码 RGB 字节完全一致。 |
| 显式 WebGL2 | `colorBackend: "webgl"`，`swangle` 实际为 ANGLE Vulkan SwiftShader Device (Subzero)，无 fallback 报警；重复 RGB 字节一致。 |
| 无 WebGL2 | `swiftshader` 无上下文；每次色卡渲染只报一次 `[onevideo] media color: WebGL2 → CPU (no WebGL2 context)`；重复 RGB 字节一致，且与同 GL 设置的 CPU 整帧相同、所有 ROI 与 F0 CPU 相同。仅 P3 的对照不同，证明没有略过陡表。 |
| 坏表 | 缺失：`file missing`；截断：`expected exactly 8 RGB rows, got 1`；坏 token：`line 2: expected an RGB triple or supported 3D .cube header`。三者都报告素材/路径、不写入替代表；正常 `onevideo stills --scene chart` 对坏 token 退出 1，未产出帧。 |

同为 `swangle`，P3 单独转换及 P3+陡表的 CPU/WebGL2 **全帧最大通道差均为 0、变更字节数均为 0**，两画幅相同。G6 的矩阵结果先量化成 8-bit，单次舍入预算 1 码值；F0 陡表在 0.5 以下斜率为 0、以上为 2，故该点可被放大到最多 2，再加 LUT 输出的舍入 1。测试还用 WebGL 实测矩阵输出逐块验证 `max(0, 2 * code - 255)` 的最终舍入，而不是扩大现有金样门限。跨 GL 设置不作为 G6 数值比较；回退只与同设置 CPU 比较。

未配置与恒等 LUT（CPU、显式 WebGL）色卡全帧字节一致。正式 V4 关态交付复跑 manifest 同 SHA，所有清单 PNG 哈希不变。单独的 `swangle` 对照与 V4 默认渲染设置相比，色卡和档案照同字节，景深 PNG 最大差 3 码值；这个跨渲染设置的差异不作恒等判定。

### 性能（各两次 PNG still，非吞吐基准）

毫秒统计 `renderStill`（含页面、图像与 PNG 写入，不含初次 bundle、composition 选择及 FFmpeg 取色）。浏览器内存为 Linux 各 Chrome CDP 进程 RSS 合计，以 50 ms 周期及前后取样峰值（可能重复计共享页，不是显存）；Node 调用前/后 RSS 在 JSON 单列。坏表在编译阶段拒绝，无渲染耗时或渲染内存。

| 画幅 | CPU ms / Chrome MiB | WebGL2 ms / Chrome MiB | 回退 ms / Chrome MiB |
| --- | --- | --- | --- |
| 16:9 | 507、567 / 468、469 | 583、367 / 467、464 | 463、427 / 444、442 |
| 9:16 | 622、491 / 534、533 | 517、549 / 528、525 | 672、599 / 557、549 |

单个静帧两次测量不可外推吞吐或硬件性能；CPU 仍为缺省。

## U6a 底图 word 实帧

- 路径：编译 `title` 场景的 `backdrop` 与自动 `word` → `Visuals` → `MediaFill`。在字出现后 0.3 秒（场景第 9 帧 / 30 fps），配对有字与仅底图的 PNG。检查实际字像素落在估算框，再按框内像素面积取 WCAG 相对亮度均值。覆盖 640×360 / 360×640、y=0.15/0.50/0.85、未写 dim（编译默认 0.62）、显式 0.38、显式 0、旧灰度网格、RGB 网格 + 陡表和旧网格 + 陡表的中性回退。
- 不均匀亮边压力样本证实：曾用静态 cover 变换取样，忽略 `MediaFill` 的运动，字框内明暗分布不符。修正将素材格点经过同一媒体位移/缩放再求覆盖，渐变仍按输出帧坐标。比较 `f2-scrim-*-edge-0-static-estimate.png`（仅以旧静态估算设置 scrim）、`*-words.png`（新估算）与 `*-plate.png`（同帧底图）。不改 scrim 强度函数、绘制、字幕或对比度阈值。
- 56 个字框中，估算与实际亮度最大绝对差为 0.00338，编译 scrim 与从实测亮度计算的 scrim 最大差为 0.01。亮边场景的绝对亮度偏差横幅从 0.02745 降到 0.00115，竖幅从 0.05236 降到 0.00189；修正后两幅该场景的 scrim 均与实测亮度推导值相同。
- 另用 `onevideo stills --force --at 0.3` 和 `onevideo preview --force --at 0.3` 在双幅压力片分别留证；`--force` 仅绕过合成夹具的幻灯片编排错误。实际 `out/qc/contrast.json` 仍拒绝 LUT 亮区（两幅均 2.9953:1）及运动亮边（横 1.7626:1、竖 1.8002:1），阈值仍为 3:1；普通文字门槛 4.5:1 不变。这不是成片通过，也不是所有时间/场景的覆盖。
- 未外推到 `media` 场景内容、`footage/parallax`、镜头轨/锚点投影、模糊边缘或任意有色旧网格。旧 luma 缺少 RGB，彩色素材仍应重新生成 RGB 网格。

## 未验收

- [ ] 真实硬件 GPU / 驱动 / 输出设备；此处仅软件 WebGL2。
- [ ] 人工观看；混剪同音轨 A/B、肤色与档案真实性签验留待 F3。

本机可选 Postman PNG 金样回归未过既有 38 dB 线（hook 33.35、snow 36.31、portrait 34.79 dB；portrait 局部 23.42 dB）。基线 `13a104d` 在同环境复现相同失败，且变更前后三张实际 PNG 文件逐字节一致；没有更新金样或降低门槛。
