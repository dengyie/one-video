# one-video 剩余模块分阶段开发路线图

当前待办、依赖与验收见 [开发总纲](master-dev-plan.md)；本页保留 P0–P4 的设计与收口历史。

> 状态：P2–P4 全部子阶段已合入（收口与遗留项见 §8）。阶段性开发总纲（文档先行，各阶段独立派单实现）。基线：`origin/main`（已合入 [PR #103](https://github.com/dengyie/one-video/pull/103) `examples/p0-documentary` 16:9 纪录片验收基线与 [PR #104](https://github.com/dengyie/one-video/pull/104) 主题二期语义表面及 `print-archive`）。

## 1. 目标与跨阶段约束

本路线图围绕 **16:9 中文事实解释 / 纪录片** 收口全部剩余模块，再做 9:16 竖屏专项扩展。所有后续阶段遵守以下不变约束：

- **模块隔离**：旁白/音频（`voice/`、`audio/`）、字幕（`captions/`）、视觉/主题（`styles/`、`library/recipes/`、`Visuals.tsx`）、渲染编排（`production.mjs`）与质检（`review/`、`vision/`）保持边界隔离；[`template/src/engine/Video.tsx`](../template/src/engine/Video.tsx) 保持薄组合根，依赖方向由 [`tests/architecture.test.mjs`](../tests/architecture.test.mjs) 与 [代码架构](architecture.md) 守住。
- **显式 opt-in 与零回归**：所有新字段均可选；未启用新配置的项目与既有 `timeline.json` 保持像素与行为不变，不要求迁移旧时间线。
- **验收与交付纪律**：
  - 所有视觉、字幕、调色改动均在 [`examples/p0-documentary`](../examples/p0-documentary/README.md) 冻结媒体与语音时序上按固定帧号做前后对照（禁止重调 TTS）。
  - 每个子阶段拆为可独立验证、独立合入的 PR，由 mango 审阅合入（不自合并）。
  - 不启动自主成片自迭代循环；不将临时渲染静帧、字体或成片提交进 Git。

## 2. 全局模块现状总览

| 模块 / 阶段 | 当前状态 | 对应文档 / 交付 |
|---|---|---|
| 音频 / 声音导演 / 发音验收 | 已完成（封板） | [`stages/voice.md`](../stages/voice.md)、[读音验收](tts-pronunciation.md) |
| 生产模式 v2 / 导演意图 / 渲染发布归档 | 已完成（封板） | [出片模式 v2](production-modes-design.md)、[制作编排](production-orchestration.md) |
| QC 0–4 期与架构边界测试 | 已完成（封板） | [质检开发计划](qc-dev-plan.md)、[`tests/architecture.test.mjs`](../tests/architecture.test.mjs) |
| 主题一期（5 套预设、片头、转场曲线） | 已完成 | [主题与画面风格](theme-style-design.md) |
| **P0：16:9 纪录片验收基线** | 已合入（PR #103） | [`examples/p0-documentary/`](../examples/p0-documentary/README.md) |
| **P1：主题二期（语义表面与标签排版）** | 已合入（PR #104） | [主题与画面风格 §4](theme-style-design.md)、[`styles/print-archive.json`](../styles/print-archive.json) |
| **P2：纪录片字幕扩展** | 已合入（P2-A [PR #107](https://github.com/dengyie/one-video/pull/107)、P2-B [PR #109](https://github.com/dengyie/one-video/pull/109)） | 见本文 §3（延续 [字幕 V2 设计](captions.md)） |
| **P3：分素材/分镜调色 + 证据镜头配方** | 已合入（P3-A [PR #106](https://github.com/dengyie/one-video/pull/106)、P3-B [PR #108](https://github.com/dengyie/one-video/pull/108)） | 见本文 §4、[调色设计](color-grading-design.md) |
| **P4：主题三期 + 9:16 竖屏专项扩展** | 已合入（P4-A [PR #110](https://github.com/dengyie/one-video/pull/110) 文档 + [PR #111](https://github.com/dengyie/one-video/pull/111) 实现、P4-B [PR #112](https://github.com/dengyie/one-video/pull/112)） | 见本文 §5（延续 [主题与画面风格 §4](theme-style-design.md)） |

---

## 3. P2：纪录片字幕扩展

**目标**：在不触碰 TTS 断行、停顿对齐与标准 SRT/VTT 导出的前提下，补齐面向 16:9 纪录片的字幕版式、作者强调与逐场/逐 cue 样式切换能力。

### 3.1 子阶段拆分

#### P2-A：克制版式预设 + 作者自定义强调
**状态：已合入（[PR #107](https://github.com/dengyie/one-video/pull/107)）。**

- **版式预设（`captions.preset`）**：在 `schemas/project.schema.json` 增加可选纪录片版式预设（如 `default`、`documentary-bar`、`clean-lower`、`archive-strip`），控制底板不透明度、内边距、圆角、阴影与锚点档位；继续复用 `shared/safe-layout.mjs` 的 `captionPlateMetrics` / `captionBand`，确保主体避让与碰撞门禁同步感知。
- **作者强调（author emphasis）**：允许在字幕文本或字幕项元数据中显式标注重点词/数字/专名（兼容现有 `Captions.tsx` 的 `KEY` 自动数字/英文识别），仅在渲染层应用字重或克制高亮色，不改动朗读文本、字数统计与停顿估算。
- **主要改动目录**：`schemas/project.schema.json`、`schemas/storyboard.schema.json`、`shared/safe-layout.mjs`、`cli/lib/captions/`、`template/src/engine/Captions.tsx`、`template/src/engine/types.ts`。

#### P2-B：逐场 / 逐 cue 样式切换
**状态：已合入（[PR #109](https://github.com/dengyie/one-video/pull/109)）。**

- **覆盖优先级**：`scene.captionCues[cue].style` / `.preset` > 场景级 `scene.captionStyle` / `scene.captionPreset` > 项目级 `captions.style` / `captions.preset`，两字段独立继承。仅在值与项目默认不同时写入字幕项。
- **cue 绑定**：按同场景 `scene.cues` 定位完整字幕行，而不是在行中间切换。短语 cue 不使用视觉提前量；秒数、相对结尾的负数和短语偏移按既有 cue 语义定位。未定义、落在行间或多个覆盖命中同一行时报错。
- **渲染与质检**：沿用项目样式的分页及时间；逐场 / 逐 cue 切换只改变既有整行或页面的呈现。字幕渲染、主体避让、叠层碰撞和无探针 QC 使用有效版式。保留字幕显隐、`captionY` 和设备保留字幕区的优先级。
- **典型场景**：普通叙述用 `line` + `documentary-bar`，核心数据或金句切 `kinetic` / `word-cards`，档案/引用镜头切克制底板或锚点。
- **主要改动目录**：`schemas/storyboard.schema.json`、`cli/lib/captions/compile.mjs`、`cli/lib/timeline/`、`template/src/engine/Captions.tsx`、`template/src/engine/types.ts`。

### 3.2 边界与非目标
- **不改动**：`cli/lib/voice/` 的 TTS 合成与停顿对齐逻辑、`captions/srt.mjs`（或 `toSrt`/`toVtt` 导出，同字幕行在新旧样式下必须逐字节一致）、`Visuals.tsx`、`Audio.tsx` 与主题表面字段。
- **不在 P2 范围**：双语轨、外部 SRT/VTT 导入、ASS 导出（均延续 [字幕 V2 设计](captions.md) 结论，后续有明确需求再单开）。

### 3.3 验收标准
1. 自动化：`npm test`、`npm run typecheck`，重点覆盖 `tests/caption-pages.test.mjs`、`tests/contrast.test.mjs`、`tests/gates.test.mjs`、`tests/schema.test.mjs`、`tests/timeline.test.mjs`、`tests/architecture.test.mjs`。
2. 兼容性：未启用新字段的项目编译产物无新增键；同一字幕行的 SRT/VTT 导出逐字节一致。
3. 视觉实证：在 `examples/p0-documentary` 冻结时序的 `launch` 与 `dates` 固定帧做前后对照，核对中英混排换行、数字/术语强调清晰度、底板对比度（正常字 ≥4.5:1）以及与 NASA 来源条/图表的零遮挡。

---

## 4. P3：分素材/分镜调色 + 纪录片证据镜头配方

**目标**：解决 16:9 纪录片中实拍、历史档案照、现代图表与 AI 生成图混剪时的观感割裂问题，并沉淀可一键复用的纪录片证据叙事配方。

### 4.1 子阶段拆分

#### P3-A：分素材 / 分镜轻量确定性调色
**状态：已合入（[PR #106](https://github.com/dengyie/one-video/pull/106)）；P0 冻结媒体的关闭 / 开启调色对照已在该 PR 完成。**

详细契约见独立设计文档 [**分素材与分镜调色设计（P3-A）**](color-grading-design.md)。核心交付：
- 新增零依赖共享模块 `shared/grade.mjs`：定义 `GradeSpec`、克制预设表、三级合并规则（`scene > asset > project`，支持显式关闭）以及确定性 CSS/SVG 滤镜映射。
- 在 `project.schema.json`、`assets.schema.json`、`storyboard.schema.json` 与时间线编译中透传可选 `grade`。
- 在 `template/src/components/Media.tsx` 统一封装媒体调色样式，接入 `MediaFill`、`FootageScene`、`MediaScene`、`FocusScene`、`SplitScene`、`PhotoStackScene`、`ParallaxScene`。
- **硬隔离**：调色仅作用于视觉媒体元素本身，绝不作用在图表、卡片、`Header`、`Credit`、`Overlay`、字幕和水印上；全片 `FilmLook`（`grain/vignette/leak`）继续保持独立后置层。

#### P3-B：16:9 纪录片证据镜头配方
**状态：已合入（[PR #108](https://github.com/dengyie/one-video/pull/108)）。**

- 在 `library/recipes/` 新增成套 16:9 纪录片配方，复用现有场景类型与 `print-archive` / `field-journal` 语义表面，不新增场景类型或 CLI 运行时：
  1. **档案定位（Locate）**：实拍/档案照底图 + 时间地点标签 + 来源条（`Credit` / `lower-third`），交代时间坐标与原始出处。
  2. **证据揭示（Reveal）**：局部放大/框选或数据图对照（`focus` / `line-chart` / `bar-compare` / `canvas`），按旁白 `cue` 逐步揭示关键数字或原始记录。
  3. **口径复核（Verify）**：对比卡/双栏对照 + 脚注口径说明（区分统计口径、日期差与精确指标），留足阅读停顿。
- 同步更新 [场景目录](scene-catalog.md) 的配方参数、适用条件与 `onevideo lib recipe` 命令，并在 `tests/library.test.mjs` 补齐真实参数的 storyboard schema 与 `onevideo validate` 验证。

### 4.2 边界与非目标
- **不在 P3 范围**：3D LUT（`.cube`）解析、广色域/色彩空间转换、WebGL/GLSL shader、AI 自动调色循环。

### 4.3 验收标准
1. 自动化：`npm test`、`npm run typecheck`，重点覆盖 `shared/grade.mjs` 单测、`tests/schema.test.mjs`、`tests/library.test.mjs`、`tests/theme-contrast.test.mjs`、`tests/architecture.test.mjs`。
2. 隔离实证：在 `examples/p0-documentary` 固定帧验证：
   - 未开启 `grade` 时与 P0 基线逐像素一致；
   - 开启分素材/分镜校准后，`launch`（实拍）与 `bootprint`（档案照）观感统一，而 `dates` 图表、来源条、字幕与水印区域像素不受调色污染，且预览对比度门禁全绿。

---

## 5. P4：主题三期与 9:16 竖屏专项扩展

**目标**：在 16:9 纪录片主链路（P0–P3）全部稳定合入后，补齐跨镜头连续编排与剪辑意图转场规则，并完成 9:16 竖屏构图重排的专项验收。

### 5.1 子阶段拆分

#### P4-A：主题三期——前后景/遮罩连续编排与剪辑意图转场
**状态：已合入（设计 [PR #110](https://github.com/dengyie/one-video/pull/110)，实现 [PR #111](https://github.com/dengyie/one-video/pull/111)）。**

详细契约见 [剪辑意图与分层转场（P4-A）](p4a-intent-transitions.md)。
延续 [主题与画面风格 §4](theme-style-design.md) 后续规划：
- **剪辑意图转场规则**：在 `cli/lib/timeline/transitions.mjs` 与 `shared/transition.mjs` 中建立剪辑意图到转场的声明式映射（如 `same-space` 同空间延续、`evidence-drill` 证据切入、`chapter-break` 换章、`time-jump` 时间跳跃），明确每种呈现的推荐与禁用场景，并与现有 `REFRAMING` 集合及 `cli/lib/review/gates-pacing.mjs` 对齐。
- **前后景 / 遮罩连续契约**：支持相邻两场基于同一帧进度 `p` 协同驱动背景层、前景主体与遮罩裁剪，保持 `from` 时间基准和 40% 最大重叠上限不变，不改用 `TransitionSeries`，不引入非确定性 shader。
- **主要改动目录**：`schemas/storyboard.schema.json`、`shared/transition.mjs`、`cli/lib/timeline/transitions.mjs`、`cli/lib/review/gates-pacing.mjs`、`template/src/engine/Visuals.tsx`。

#### P4-B：9:16 竖屏构图重排与专项验收
**状态：已合入（[PR #112](https://github.com/dengyie/one-video/pull/112)）；`line-chart`、`focus` 竖屏重排后续补齐，见 §8。**

现状：`cli/lib/timeline/aspect.mjs`（`withAspect`）和 `cli/lib/voice/variant.mjs` 已支持独立编译 `9:16` 时间线与配音/字幕变体，`tableau` 已有 `reframe`，但通用纪录片实拍、图表与证据叠层在 9:16 下缺少系统化构图保障与固定回归基线。
- **自适应重排规则**：针对 9:16 补齐高频场景（`footage`、`media`、`focus`、`line-chart`、`bar-compare` 及 P3-B 证据配方）的画面裁切锚点、图表标签密度、来源条与安全区布局策略；完善 `gates-layout` / `gates-tableau` 在竖屏下的溢出与遮挡检测。
- **9:16 验收基线**：复用既有授权素材与冻结语音时序（经 `variant.mjs` 派生，零新增 TTS 成本）构建 9:16 对照检查清单，并接入 `template/render-regression.mjs` 竖屏基线验证。
- **交付（P4-B）**：
  1. `shared/safe-layout.mjs` 的 `LOWER_THIRD` / `lowerThirdBox` 是渲染器与门控共用的来源条（`lower-third`）尺寸模型；`gates-layout` 据此检查来源条压字幕、出画、互相重叠，`--aspect 9:16` 时 `fitOverlays` 把为 16:9 写的来源条挪进竖屏安全区（只改变体时间线，分镜与 16:9 不动）。
  2. `bar-compare` 竖屏下标签放不进条形左侧时，整组标签改放在条形上方并完整显示（不再省略号截断）；横屏布局不变。
  3. 竖屏基线：`node template/render-regression.mjs --p0-portrait <恢复了冻结素材的 p0-documentary 副本>` 从冻结的 16:9 语音时序派生 9:16（零 TTS），要求无 layout 问题，并比对 [`tests/fixtures/p0-portrait`](../tests/fixtures/p0-portrait/README.md) 的叠层位置与 3 个固定关键帧（PSNR ≥ 38 dB）；`ONEVIDEO_P0_ROOT=<目录> npm test` 跑同一检查。

### 5.2 验收标准
1. 自动化：`npm test`、`npm run typecheck`，重点覆盖 `tests/timeline.test.mjs`、`tests/motion.test.mjs`、`tests/gates.test.mjs`、`tests/variant.test.mjs`、`tests/render-regression.test.mjs`。
2. 兼容与回归：16:9 旧项目与 `examples/p0-documentary` 基线零回归；9:16 样本通过 `onevideo validate`、`onevideo preview` 对比度门禁与固定关键帧像素回归。

---

## 6. 派单顺序与并行建议

每个子阶段对应一个独立 PR，按以下依赖推进：

| 顺序 | 子阶段 | 前置依赖 | 可并行项 | 核心交付 |
|---|---|---|---|---|
| 1 | **P2-A** 字幕版式预设 + 作者强调 | `main`（已完成 P0/P1） | 可与 P3-A 并行 | `captions/` + `Captions.tsx` + schema |
| 2 | **P2-B** 逐场 / 逐 cue 字幕样式切换 | P2-A | 可与 P3-A/B 并行 | 场景/cue 覆盖编译与渲染 |
| 3 | **P3-A** 分素材 / 分镜轻量调色 | `main`（已完成 P0/P1） | 可与 P2-A/B 并行 | `shared/grade.mjs` + `Media.tsx` 媒体层隔离 |
| 4 | **P3-B** 纪录片证据镜头配方 | `main`（推荐在 P3-A 后合入以便带调色范例） | 可与 P2-B 并行 | `library/recipes/` + `scene-catalog.md` |
| 5 | **P4-A** 主题三期（连续动作与意图转场） | P2 + P3 稳定合入 | 可与 P4-B 独立评审 | `transitions.mjs` + `Visuals.tsx` |
| 6 | **P4-B** 9:16 竖屏重排与专项验收 | P2 + P3 稳定合入 | 可在 P4-A 之后或并行 | 竖屏构图规则 + 9:16 回归基线 |

## 7. 明确延后项（暂不排期）

以下能力当前无阻塞性需求，不混入 P2–P4，待业务明确需要时单独写设计文档再立项：

- 双语字幕轨、外部 SRT/VTT 导入、ASS 字幕导出；
- `.cube` 3D LUT 解析、色彩空间管理、WebGL/GLSL shader；
- 盲评样本库（[`benchmarks/README.md`](../benchmarks/README.md)）中授权清关为 0 的历史成片补齐（依赖外部素材与配音版权梳理，不属于代码功能缺口）。

## 8. 收口状态与遗留项

P2–P4 全部子阶段已合入 `main`，本路线图内没有待开发阶段；另有 CLI 命令解耦（[PR #113](https://github.com/dengyie/one-video/pull/113)）把命令间调用改为调用 `cli/lib/*`。新工作需先写设计文档再立项。以下为收口跟进项和剩余的非阻塞验收项：

- **P4-B 竖屏覆盖面**：已补齐 `line-chart` 的标题与轴区留白、横轴标签避让、边缘标注，以及 `focus` 的素材/遮罩/标记投影和字幕安全区。16:9 布局不变。`gates-tableau` 仍只检查 tableau，现有规则已经使用画幅几何；没有对应的新增回归样本。
- **P3-B 复核配方节奏**：已新增可选的 [`documentary-verify-reveal`](scene-catalog.md)；长旁白先用口播驱动的 `bar-compare` 揭示数据，随后用原 `documentary-verify` 短卡说明口径，仍遵守现有 rhythm 阈值。
- **Postman 像素回归**：`ONEVIDEO_RENDER_REGRESSION=1` 在 Devin VM 上与 `origin/main` 同分失败（环境漂移，非代码回归），需在固定渲染环境重建基线后再接入门禁。
- **人工试听**：P3-A / P2-B 等验收只做了技术 QC（响度、峰值、对比度），未做人耳试听。
- 其余延后能力见 §7。
