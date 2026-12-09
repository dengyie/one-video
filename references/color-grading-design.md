# 分素材与分镜调色设计（P3-A）

> 状态：P3-A 已合入（[PR #106](https://github.com/dengyie/one-video/pull/106)），P0 冻结媒体的关闭 / 开启调色对照已完成。总路线见 [剩余模块分阶段开发路线图](phased-dev-roadmap.md)。本设计只覆盖视觉媒体层的轻量、确定性色彩校正；不改全片 `look` 纹理层，不改字幕、图表、音频、出片模式或 QC 阈值。

## 1. 现状与缺口

当前视觉后期仅有两类能力：

- **全片 `look`**（[`schemas/project.schema.json`](../schemas/project.schema.json) `look: { grain, vignette, leak }`，由 [`template/src/components/Overlay.tsx`](../template/src/components/Overlay.tsx) 的 `FilmLook` 渲染）：叠加在整个 `VisualTrack` 之上、`Captions` 之下，适合做统一的胶片颗粒与暗角，但无法针对单条素材纠偏。
- **局部遮罩与模糊**（[`template/src/components/Media.tsx`](../template/src/components/Media.tsx) 的 `dim`/`blur`，[`template/src/scenes/Footage.tsx`](../template/src/scenes/Footage.tsx) 的 `tint`）：用于压暗背景衬托前景文字，不解决多源素材色彩不一致问题。

在 16:9 中文纪录片中，同一支片子常混剪 NASA/图库实拍视频、泛黄或低对比历史档案照、AI 生成图与现代数据图表。缺少素材级与分镜级调色会导致：

1. 相邻镜头曝光、色温、饱和度跳变明显；
2. 若在场景根容器或全片层硬加滤镜，会连带污染图表颜色、来源条、卡片与字幕对比度。

## 2. 设计原则与非目标

### 设计原则
- **轻量且确定性**：全部调色由纯函数映射到 CSS `filter`，色偏和抬黑用保留透明度的 SVG 色彩矩阵实现。不依赖 GPU/WebGL 状态。
- **严格媒体层隔离**：只作用于照片/视频素材渲染节点，绝不作用于图表 SVG、数据卡片、`Header`、`Credit`、`Overlay`、`Captions` 与 `Watermark`。
- **显式 opt-in、随时可关闭**：未配置 `grade` 时返回空样式，与当前渲染逐像素一致；支持在更细粒度显式关闭（`grade: false` 或 `preset: "none"`）。
- **与 `FilmLook` 正交**：`grade` 负责把不同来源的素材拉齐到统一色彩基准；`look`（`grain/vignette/leak`）继续在全片视觉层之上提供统一质感，互不替代。

### 非目标（P3-A 不做）
- 不解析 `.cube` 3D LUT，不做 ACES/Rec.2020 色彩空间管线；
- 不引入 WebGL/GLSL shader 或额外浏览器运行时依赖；
- 不做自动色彩匹配（AI 看图自动调色）或自动审片重渲染循环。

### G5｜`.cube` 3D LUT（独立于 P3-A 滤镜）

- **启用范围**：在 `plan/assets.json` 的素材条目声明 `lut: { file: "luts/warm.cube", license: "project-owned", source: "本项目生成" }`。`file` 相对于项目的 `public/`，仅接受 `luts/` 下的本地 `.cube` 文件；`license`、`source` 必填，第三方表必须记录实际授权及出处（可加 `author`），不内置第三方 LUT。已有 `grade` 仍是 CSS/SVG，二者独立；去掉 `lut` 或设置 `lut: false` 即关闭 LUT，不读取文件。若需同一原始文件在另一镜头不调色，可用不同的素材 ID。
- **文件子集**：仅支持 2–33 格/轴的纯 3D 表（≤ 4 MiB），红轴最快、蓝轴最慢；支持可选 `TITLE`、`#` 注释及 `DOMAIN_MIN/MAX`（默认 0/1）。输入与表值为归一化 sRGB 编码 RGB；域端点须在 `[0,1]` 且每轴 `min < max`，超出所声明域的输入钳制到该轴边界。表值必须有限且在 `[0,1]`，表行数必须恰为 `size³`，不支持 1D/shaper、HDR 或广色域。
- **执行**：编译时严格校验并把表值、源 SHA-256 与出处写入时间线；文件缺失、越界或格式错误以素材 ID 报错，不自动替换。P3-A 媒体绘制层用 CPU 三线性插值，按 RGB 8-bit 量化，保留透明度，再应用既有 CSS 滤镜和模糊。图片、帧序列与视频解码帧走同一算法；带深度的前景与背景使用同一 LUT，不处理深度图/遮罩本身。无 LUT 及标准域恒等表走原有绘制路径，不增加 DOM，不依赖 GPU 或网络。色卡与渲染产物用于复核，现有最终像素对比度门禁不变。

## 3. 契约与 Schema 设计

### 3.1 共享纯模块 `shared/grade.mjs`

遵循 `shared/` 零依赖约定（`// @ts-check` + JSDoc，不引入 node/react/remotion，由 `tests/architecture.test.mjs` 守住）：

```js
// GradeSpec（所有数值均为相对恒等值的偏移量，省略或 0 表示不改动）
{
  preset?: "none" | "neutral" | "archival-clean" | "archival-warm" | "archival-mono" | "documentary-matte",
  exposure?: number,     // [-0.5, 0.5]，映射 brightness(1 + exposure)
  contrast?: number,     // [-0.4, 0.4]，映射 contrast(1 + contrast)
  saturation?: number,   // [-1.0, 0.5]，映射 saturate(1 + saturation)，-1 为去色
  temperature?: number,  // [-0.5, 0.5]，正值偏暖、负值偏冷
  tint?: number,         // [-0.3, 0.3]，正值偏品红、负值偏绿
  fade?: number          // [0, 0.35]，用于档案照柔和黑位
}
```

核心导出纯函数：
- `GRADE_PRESETS`：只读预设表，数值克制，避免过度饱和或暗部死黑。
  - `none`：恒等（显式关闭继承调色）。
  - `neutral`：微调对比与饱和（轻度统一现代实拍）。
  - `archival-clean`：轻度降饱和、微提对比，收干净老照片发灰感。
  - `archival-warm`：轻度暖色温 + 降饱和 + 柔和黑位，适配 `field-journal` / `print-archive`。
  - `archival-mono`：克制黑白档案感（高可读灰阶，保留细节）。
  - `documentary-matte`：柔和低反差纪录片质感，适合衬托前景文字与来源条。
- `resolveGrade(projectGrade, assetGrade, sceneGrade)`：
  - 合并优先级：**`scene > asset > project`**。
  - 任一层传入 `false` 或 `{ preset: "none" }` 时立即截断继承，返回 `null`（不输出任何滤镜）。
  - 同级或下级可先展开 `preset` 基础值，再用显式数值字段覆盖；所有数值按声明区间钳制。
- `gradeToMediaStyle(grade)`：
  - 返回 `{ filter?: string }`；色偏和抬黑在同一滤镜中合成，不额外绘制矩形色罩，因此透明抠图与留黑边不会着色。
  - 当所有参数均为恒等值或 `grade` 为 `null` 时返回 `{}`，保证未配置项目零 DOM/样式变化。
- `combineMediaFilter(gradeFilter, blurPx)`：
  - 与现有 `MediaFill` / `FootageScene` 的 `blur(${blur * u}px)` 安全拼接，避免调色覆盖模糊或模糊覆盖调色。

### 3.2 Schema 与编译透传

| 文件 | 新增可选字段 | 作用范围 |
|---|---|---|
| [`schemas/project.schema.json`](../schemas/project.schema.json) | 顶层可选 `grade`（`GradeSpec \| false`） | 项目级视觉媒体默认基准（区别于全片纹理 `look`） |
| [`schemas/assets.schema.json`](../schemas/assets.schema.json) | 素材条目可选 `grade`（`GradeSpec \| false`） | 单条素材校准（如把偏绿的实拍或偏灰的档案照拉齐） |
| [`schemas/storyboard.schema.json`](../schemas/storyboard.schema.json) | `scene.backdrop.grade`；媒体类场景 props（`footage`、`media`、`focus`、`split`、`photo-stack`、`parallax`）的可选 `grade` | 单个镜头覆写或关闭调色 |

编译层（`cli/lib/assets/compile.mjs`、`cli/lib/timeline/compile.mjs`）：
- 将已解析的媒体 `grade` 写入 `timeline.assets[id].grade` 与场景/底图对应字段；未配置任何 `grade` 时不写入该键，保证旧时间线快照不变。
- `template/src/engine/types.ts` 同步声明可选 `GradeSpec` 类型。

## 4. 渲染层隔离与合成顺序

媒体调色严格限制在媒体绘制层内部，整帧合成顺序如下（自底向上）：

```
1. 媒体元素（<Img> / <ClipVideo> / 深度画布） ← 应用 grade CSS filter
2. 可选色偏 / 抬黑位（wash）              ← 在同一媒体滤镜内合成，再应用现有 blur
3. 局部 dim 渐变压暗层                     ← 现有 MediaFill / FootageScene 行为不变
4. 场景前景内容（图表、卡片、文字、标题）    ← 不受 grade 影响
5. Header / Credit / Overlays（来源条等）   ← 不受 grade 影响
6. FilmLook（全片 grain / vignette / leak）← 独立层，保持原位置与原行为
7. Captions                                ← 不受 grade 影响
8. Watermark / QcBounds                    ← 不受 grade 影响
```

实现要求：
- 在 [`template/src/components/Media.tsx`](../template/src/components/Media.tsx) 统一提供媒体调色封装（`mediaGrade` 与 `mediaStyle`），供 `MediaFill`、`FootageScene`、`MediaScene`、`FocusScene`、`SplitScene`、`PhotoStackScene`、`ParallaxScene` 共用，禁止在各个场景里手写重复的 CSS `filter` 拼接。
- 涉及深度前景抠图（`ForegroundCut` / `ParallaxCanvas`）时，同一素材的前景层与背景层读取同一解析后的 `grade`，避免主体与背景色温割裂。

## 5. 与 QC 及其他模块的边界

- **对比度门禁**：`ContrastProbe` 与 `cli/lib/review/contrast.mjs` 采集的是最终渲染的背景像素；若调色过亮导致字幕或来源条对比度低于 4.5:1 / 3:1，现有 `onevideo preview` 门禁会自动拦下，不需要为调色新增豁免或重复规则。
- **叠字自动底衬**：有亮度网格时，编译器按媒体实际继承的调色估算亮度，再计算 `word` 叠字的自动底衬。网格不含原色，估算不能替代实帧对比度门禁；显式 `scrim` 不受影响。
- **渲染确定性检查**：`template/render-lint.mjs` 保持原规则；`shared/grade.mjs` 纯函数不引入随机数、时钟或外部请求。
- **架构守卫**：`shared/grade.mjs` 属 `shared/` 叶子模块，CLI 与模板双向复用；不新增 `cli/lib/` 顶层域。

## 6. 验收与测试计划

1. **单元测试**：
   - `tests/shared.test.mjs`（或独立 `tests/grade.test.mjs`）：覆盖 `resolveGrade` 三级合并、`false`/`none` 截断、越界钳制、恒等输入返回空样式、`combineMediaFilter` 与 `blur` 组合。
   - `tests/schema.test.mjs`：覆盖 `project` / `assets` / `storyboard` 对合法预设、合法数值、越界数值和非法字段的校验。
   - `tests/timeline.test.mjs`：验证未配置时不增加 timeline 键；配置后正确透传且不影响音轨、字幕与帧时长。
   - `tests/architecture.test.mjs`：验证 `shared/grade.mjs` 无违规依赖、模板分层与 `Video.tsx` 薄组合根不变。
2. **渲染与隔离实证**：
   - 运行 `npm test` 与 `npm run typecheck`。
   - 基于 [`examples/p0-documentary`](../examples/p0-documentary/README.md) 冻结媒体与语音时序，按固定帧号抽取对比图：
     - **默认关闭对照**：与 P0 基线逐像素一致；
     - **开启调色对照**：为 `launch` 实拍与 `bootprint` 档案照分别应用素材级/场景级校准，人工核对多源观感一致性，同时确认 `dates` 图表、NASA 来源条、字幕区域像素未被误调色且 `onevideo preview` 对比度门禁通过。
