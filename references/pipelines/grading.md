# 滤镜／调色管线 · 媒体层内的色彩一致性

## 现状与目标

[P3-A / G5 / G6 调色设计](../color-grading-design.md)是既有合同。已支持三级 `grade`（CSS/SVG）、受许可的本地 3D `.cube`、显式输入色彩空间转换、默认 CPU 与可选 WebGL2。[`assets/compile.mjs`](../../cli/lib/assets/compile.mjs) 只加载所需 LUT 并通过 `assets/lut.mjs` 校验文件；[`Media.tsx`](../../template/src/components/Media.tsx)、`MediaColor.ts` 与 `Depth.tsx` 在媒体绘制路径执行。G5/G6 已有色卡和回退证据；真实混剪的 C2/E3 收口、固定环境色彩一致性与 U6a 的签验仍需留证。

目标是在同一镜头/音轨下拉齐偏色，保留档案信息与可比色块；关闭后回到原像素。在已定义媒体路径内让编译估算和实帧可对照，而不是用滤镜掩盖曝光、排版或取材问题。

## 模块边界

- `shared/{grade,colorspace,cube,media-color,mediadim}.mjs` 持有纯计算；不让 WebGL、DOM、ffmpeg、文件 IO 进共享层。素材条件与 LUT 文件/哈希归 `assets/`，编译由 `timeline → assets/vision/core` 等现有白名单取数据；CLI 不读模板。
- `Media.tsx` / `MediaColor.ts` / `Depth.tsx` 执行素材色彩；场景给媒体组件传数据，不在 scenes 或 Video 挂全画面调色 CSS。Vision/预览探针和 review 只测量，不回写输入。字幕位置、字色、声音无调色依赖；全片 `look` 归[特效](effects.md)。

## Schema 与兼容合同

| 字段 | 合成、缺省与失败 |
|---|---|
| 项目 `grade` → 素材 `grade` → 分镜 `backdrop.grade` 或支持的媒体 `props.grade` | 从通用到具体依 `shared/grade.mjs` 合并；`false` / `preset: "none"` 清除继承，未设置/恒等不加滤镜。时间线分层保存输入，`mediaGrade` 解析有效参数；不能把清除继承写成未设置。 |
| 素材 `lut: {file, license, source, author?}` | 仅项目 `public/luts/` 本地 `.cube`；编译产物在 `assets[id].lut` 保存 `sha256`、解析表和来源；`false`/缺省不读文件。坏文件必须可诊断，不以任意表代替；有效恒等 LUT 不改像素。 |
| 素材 `colorSpace`、项目 `render.colorBackend` | 仅显式 SDR `display-p3`/`rec2020` 做原色转换，`srgb`/`rec709` 或缺省不处理；工作/输出 sRGB SDR 8-bit。默认 CPU 不写后端键；显式 `"webgl"` 写入时间线。GPU 不可用或失败回 CPU 并诊断，不略过色彩步骤；比对误差按 G6 各取整点和 LUT 斜率解释，不笼统放宽。 |

顺序固定：解码 → 输入空间 → LUT → CSS/SVG grade 与 blur → 媒体 dim；同一素材的深度前/后景走同一色彩合同，深度图/遮罩不变。非媒体的图表、卡片、Header、Credit、Overlay、字幕、水印不受 grade/LUT/输入色域影响。计划保留 v1 及项目、素材、分镜三份 schema，先扩用例不加字段；未配置的旧项目与已编译时间线保持逐像素一致。既有带配置的结果也不能无故改色；若证据指向缺陷，明示命中范围、保留旧默认和无关路径，涉及合同变化时先独立审可选开关/版本与迁移。

## 分阶段 TODO

- [x] **F0 · 证据底片（机械）。** [固定夹具与复现命令](../../tests/fixtures/grading-f0/README.md)复用 V4 双幅 PNG 交付包，覆盖灰阶/饱和色卡、中性 LUT、陡峭 LUT、近肤色、NASA 档案照与深度遮罩；冻结输入声明、版本及 SHA-256，记录关态帧号、取色 ROI 与参考值。人工观看留待 F3。
- [x] **F1 · 三级滤镜收口（机械）。** `grade` / schema 单测锁定混合、覆写和越界；`timeline` 验证 v1 序列化不丢失任何一级的显式关闭。Chromium 的 [F1 回归](../../tests/fixtures/grading-f1.mjs)（`ONEVIDEO_RENDER_REGRESSION=1 node --test tests/render-regression.test.mjs`）验证缺省/恒等/关闭像素、静态图、非零偏移 MP4 与 JPEG 帧序列、景深前/后与未着色遮罩，以及底图 dim/blur 四种组合。用 F0 色卡与预先调色的底图分别对照色彩顺序和图表、卡片、Header、Credit、Overlay、字幕、水印的逐字节一致性；未加全画面滤镜。混剪人工观看留待 F3。
- [x] **F2 · 输出后端与对比度（机械）。** [实帧证据与复现](../phase-f2-evidence.md)：缺省 CPU 与显式软件 WebGL2 双幅最大通道差 0，回退有诊断且保留转换与 LUT，坏表拒绝，不替换。记录重复帧哈希、耗时与内存。复核 [U6a](../upstream-dev-plan.md#u6a--mediafill-底部渐变与自动-word-scrim-的采样差异)：默认/显式 dim、旧 luma 与 LUT 的底图字框实测，并用对照帧定位和修复静态估算漏计媒体运动；未降低对比度阈值。真实硬件 GPU 与人工观看均未验收。
- [x] **F3 · 混剪验收（机械）。** [双幅关/开复现与证据](../phase-f3-evidence.md)：同素材与音轨，双幅对比度及 QC 通过；隔离 UI 和无媒体全合成帧的关/开及两次重抓帧逐字节相等。保留 CPU 默认和旧项目无调色默认。
- [ ] **F3 · 人工观看。**
- [ ] **F3 · 真实硬件 GPU / 实际设备。**

## 验收门

- **机械：** `node --test tests/{architecture,schema,grade,cube,colorspace,contrast,timeline,render-regression}.test.mjs`，再按环境显式打开浏览器回归。无配置、恒等、关闭以及不受影响的 UI 区域在同环境逐字节相等；色卡转换方向与数值随 G5/G6 夹具对照，检查同帧 JPEG/PNG 与编码后 MP4 的采样误差；PNG 金样 ≥38 dB 不能代替局部 UI 像素比较。双幅 `onevideo stills`/适用项目的 `onevideo preview` 保留关键帧及文字对比度报告（普通 4.5:1、大字 3:1），渲染后分别 `qc`，不将抽样当全覆盖。
- **人工：** mango 看关/开混剪片和同帧对照：肤色、档案真实性、黑白层次、镜头衔接、字幕/出处/图卡/水印不变色，确认不是重口风格压过内容。标注画幅和帧号及可接受色差；没有做真实 GPU/设备就列未覆盖。

**非目标：** 自动 AI 调色、HDR/PQ/HLG、ACES / log 处理、全帧 LUT、GPU 设默认、修复片源已丢失的信息、混音和转场设计。
