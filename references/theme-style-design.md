# 主题与画面风格：第二轮开发设计

> 状态：记录分期设计与第二期主题契约。设计基线：主分支已合入 PR #71。本轮只负责主题、画面构图、排版、配色、背景、画面动效与转场；字幕、出片模式、质检、素材、渲染基础设施和音频仍由各自模块负责。

## 1. 现状与缺口

| 已有能力 | 缺口与切入点 |
| --- | --- |
| [四个预设](../styles/)以 `style` 选择，`theme` 按一级对象合并；[项目 schema](../schemas/project.schema.json)校验已知字段；`look` 是独立整片叠加，项目值优先于预设值。 | 有颜色、字体和动效默认值，缺少从一种视觉语言出发、跨几种镜头可照抄的完整范例。不要通过改旧预设来强推新风格。 |
| PR #71 已有 `fonts.display`、`titleLayout: "editorial"`、徽标前景对比度、`chapterTransition` 和[可编辑纪录片片头](../examples/editorial-documentary/)。 | 现有示例只有片头和章节页，不能验证一条证据如何进入、被揭示并留给观众读。叠层与场景仍有固定的深色底和排版值；更换浅色底不能只反转主色。 |
| [场景配方](../library/recipes/)经 [`fillRecipe`](../cli/lib/library/catalog.mjs) 生成独立的 storyboard JSON，已有标题、图表、地图、实拍等片段。 | 不需要第二个注册表；缺的是同一风格下的成组配方、横竖实例，以及每种构图承担什么叙事任务的说明。 |
| [转场编译](../cli/lib/timeline/transitions.mjs)计算重叠，[画面层](../template/src/engine/Visuals.tsx)包含 12 种呈现；`shared/transition.mjs` 已放置部分共用数学。 | 常规交界的进度曲线写死在呈现调用处。不能只调整加速度而保持相同的时间轴和转场外观类型；不该为此引入第二套调度。 |

## 2. 公开源码对照与取舍

以下是本轮实际查阅的源码快照。借鉴的是设计与契约，不复制实现或资产，也不引入这些运行时。

| 项目 | 源码怎么做 | 在 one-video 的选择 |
| --- | --- | --- |
| **HyperFrames** | [data-chart 清单][hf-block]列出源码文件、参数、画幅及预览；[add][hf-add]把文件安装到项目。[编排指南][hf-look]让配色和字体通过根变量供场景件共享，不等于仓库网站品牌自己的 [DESIGN.md][hf-design]。[shader 接缝][hf-shader]将进度传给具名 shader；[check][hf-check]把运行时、布局、动效和对比度放入浏览器检查。 | 用现有 `lib recipe` 输出可直接编辑的分镜，不加 HTML 运行时。把字体、颜色选取集中到 `styles/`；视觉验证用实际帧而非只看片段 JSON。Shader 不是一期需求，浏览器测量由 QC 所有。 |
| **Remotion** | [TransitionSeries][rem-series]按重叠量回移后一序列；[linearTiming][rem-linear]和 [springTiming][rem-spring]独立提供帧数和进度；[wipe][rem-wipe]只依据进度和方向绘制裁剪。[Still 模板][rem-template]把可改参数、schema 和默认预览绑在同一组件契约。 | 借鉴 timing/presentation 分离，但保持 `from` 和现有视觉重叠不变；不能改用会重排序列的 `TransitionSeries`。配方也应有明确参数和可重复的预览。 |
| **Editly** | [transition.ts][ed-transition]将方向别名解析为同一个方向 shader + 参数 + 曲线，另有随机选择；[`index.ts`][ed-index]限制相邻片段重叠长度并按进度混合两帧；[sources/index.ts][ed-sources]按类型派发图层，复合标题可展开为底层 + 文本层。 | 采用小而确定的曲线集合、复用背景/场景/叠层，不为每种方向新建一种场景。保留 one-video 的 40% 上限；不用随机默认、GL 采集或 audio crossfade。 |
| **OpenMontage** | [Playbook 加载器][om-loader]读取并校验命名 YAML；[Flat Motion Graphics][om-style]把构图、纹理、角色字体、配色和运动目的写在一处。[slideshow_risk][om-risk]分别观察镜头重复、装饰大于信息、运动意图弱与文字卡占比，而不只数有多少动画。 | 主题是一套可复用的构图/信息策略，不是颜色皮肤。把这些因素转成配方说明和创作手册，不新增分数或阻断；上游的音频与素材字段不带过来。 |
| **Motion Canvas** | [makeScene2D][mc-scene]注册生成器场景，[createSignal][mc-signal]把值与插值分开；[示例场景][mc-example]以 `yield*`、并行动作和停顿安排视线，[`slideTransition`][mc-slide]分别推动前后两场。 | 借鉴「出现主体 → 揭示证据 → 留出阅读」与前后场同用一个进度；仍以 Remotion 帧号、现有 cues 和 `shared/` 插值求值，不引入协程或 canvas 场景运行时。 |

## 3. 目标架构与兼容约束

- **创作层**：`styles/*.json` 定义机器可读视觉默认值；`library/recipes/*.json` 定义可复制的画面片段；`references/scene-catalog.md` 承载风格说明、适用条件和配方命令。配方复制进 `plan/storyboard.json` 后可独立编辑；已经复制的内容不随库更新，不在渲染时读库，更不在线取模板。
- **编译层**：在 `schemas/project.schema.json` 与 `schemas/storyboard.schema.json` 保持转场词汇一致。时间线只传已解析的主题和局部呈现参数；相邻场景共用一份交界决策。边界优先级保持 `next.enter → prev.exit → 同设备 / inherit 连续性 → chapterTransition → theme.transition`，默认 fade 防连用策略、短场上限及开头/结尾行为不变。显式配置择一，不把默认曲线偷偷继承给显式场景转场。
- **画面层**：`VisualTrack` 只负责把重叠进度交给现有呈现函数；`Backdrop`、场景与叠层仍各自绘制。`Video.tsx` 保持薄组合根。涉及编译/渲染/门控共同依赖的插值或几何收在无依赖的 `shared/`，不从渲染器反向 import CLI。
- **模块接口**：不改 `timeline.captions`、字幕安全区或字幕样式，不改变旁白/音效时间戳；出片模式仍可独立选择风格；已存在的 QC / 预览可以读公开的时间线和最终画面，本轮不新增规则、探针、豁免或流水线依赖。无新配置的项目应保持原画面，旧 timeline JSON 无需迁移。

## 4. 分期实施

### 第一期：本分支后续实现 PR

1. **做出一个完整视觉样例**：新增一个明确选择才生效的「现场档案」预设 `field-journal`，用现有 `colors`、`fonts.display`、`palette`、背景和 `look` 角色，提供中英字体回退、稳定的前景与强调色、克制的胶片质感。保持四个旧预设以及各生产模式默认值原样。样例以档案片头和章节页串起至少三个非文字主导的镜头：证据总览、细部揭示、结果回看；不用旁白生成或在线资源。
2. **让做法可以复用**：在 `library/recipes/` 补两种互补画面——进入一条图表证据、用画布镜头强调局部；优先复用已有 `line-chart`、`canvas`、`cues` 和镜头机制，不加场景类型或 CLI。支持改标题/标注等内容；用生成后的分镜展示 16:9 与 9:16 不只是等比缩小。范例的三条创作约束：每镜有信息目的，章节之间改变视觉尺度而不是重复卡片，动效只服务引导视线或揭示、揭示后留足阅读。
3. **分离交界进度**：为内部交界的新版转场对象增加可选 `easing: "ease-in-out" | "linear" | "ease-out"`。输入可来自 `enter` / `exit` 或主题普通/章节默认；只把选中的曲线串入编译后的 `transitionIn` 和 `transitionOut`，省略时不增加 timeline 键、按现有 `easeInOut` 表现。用 `shared/transition.mjs` 归一化、限定进度并复用 `shared/ease.mjs`；`dip` 的两个半段沿用原分段，在各段使用选定曲线，保证中点黑场；`cut` 无进度、首尾 fade 不采用此参数。示例至少演示一个明确用途的变速转场，时间轴数据不随曲线变化。

### 第二期：语义表面与排版角色

在项目配置中选择 `"style": "print-archive"` 可试用浅色印刷表面：深色画布配浅色文字，纸色卡片和标签另用深色文字。也可在原有预设上只覆盖需要的 `theme.colors` 与 `theme.fonts.label`。项目字段仍按原有规则覆盖预设字段，不需要迁移旧时间线。

| `theme.colors` 配对 | 用途 | 省略时 |
| --- | --- | --- |
| `surface` / `onSurface` | 普通数据卡、对比卡 | 原有 `surface`；旧文字、弱化和强调色不变 |
| `surfaceElevated` / `onSurfaceElevated` | 指定了图片或视频 `backdrop` 的卡片 | 原有半透明深色玻璃与原文字颜色；仍保留模糊和阴影 |
| `header` / `onHeader` | 场景标题栏及副标题 | 无底色；`text` / `muted` |
| `overlay` / `onOverlay` | 下三分之一来源条、印章、实拍说明 | 各自原来的半透明底色与文字 |
| `labelSurface` / `onLabel` | 视觉叠层标签、标注和素材署名 | 各自原来的底色与文字 |

换底色时建议同时设置对应的前景色。卡片明确指定的局部强调色仍优先用于相关文字；装饰性的边条、图表系列、闪光和光效仍使用各自的规则。`fonts.label` 用于副标题、卡片标签和说明、图表文字标签/图例以及叠层小字；省略时用 `fonts.body`。数字仍用 `fonts.number`，标题仍按原来的标题规则。旁白字幕不使用这些表面或字体。

不透明表面可用 WCAG 对比度核对；半透明表面覆盖照片或视频时，需在实际帧中检查背景细节和文字的可读性。

画布只给实际绘制底板的统计卡和条形图使用 `onSurface`。选择 `onSurface` 后，如果进度条的候选填色与轨道色不足 3:1（或不能用不透明十六进制色值核对），渲染器会选用对比色；旧项目仍使用原填色和轨道色。

### 后续（独立 PR）

- **第三期：背景/连续动作与转场目录。** 按需要扩展用同一帧进度驱动的前后场遮罩、背景和前景分层；只增加与剪辑意图对应的呈现（如同空间衔接、跨章节换幕），逐一给出使用/禁用场景。只有在确定性、CPU 渲染成本和输出兼容性有证据时才评估 shader；没有证据则继续用 CSS/SVG，不换引擎。

## 5. 验证与交付

- **契约**：`npm test` 和 `npm run typecheck`（使用 NVM）。覆盖两处 schema 对合法/非法曲线、旧形式输入的处理；在 `tests/timeline.test.mjs` 验证入场优先、同设备/继承、章节默认、短场上限、首尾、左右同值，以及 opt-in 前后 `from`、duration、音频/字幕时间不变。测试共享曲线端点、分段与取值范围；继承默认的既有断言不能为通过新功能而改写。
- **创作可用**：扩充现有 `tests/library.test.mjs` 的场景验证，以真实配方参数通过 storyboard schema；样例要通过 `onevideo validate`，不增加 QC 豁免。静态不透明主题文字继续用 [WCAG 数学](../shared/contrast.mjs)核对，正常字 4.5:1；含图片、透明叠层或运动的情况以实际帧为准。
- **渲染实证**：固定 Remotion、Chromium、CJK 字体和源分镜，存本地 16:9 / 9:16 的片头、证据揭示、章节帧和交界起/中/终帧。比较同一时间轴下默认与 opt-in 画面，另用不选择新字段的旧项目做前后像素基线。检查 CJK/英文换行、数字及标注在小屏可读、画面不跳边且 QC 的既有测量接口仍能读帧。记录检查结果与路径，不把临时 still、字体或完整成片入库。
- **交付节奏**：先提交本文供确认，后续再写一期代码和测试。实现 PR 通过 CI / Devin Review 后再交由 mango 审阅，不自主运行完整出片质量轮次。

[hf-block]: https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/registry/blocks/data-chart/registry-item.json
[hf-add]: https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/packages/cli/src/commands/add.ts
[hf-look]: https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/skills/hyperframes/references/look.md
[hf-design]: https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/DESIGN.md
[hf-shader]: https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/packages/shader-transitions/src/seamTransitionLoop.ts
[hf-check]: https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/packages/cli/src/commands/check.ts
[rem-series]: https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/transitions/src/TransitionSeries.tsx
[rem-linear]: https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/transitions/src/timings/linear-timing.ts
[rem-spring]: https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/transitions/src/timings/spring-timing.ts
[rem-wipe]: https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/transitions/src/presentations/wipe.tsx
[rem-template]: https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/template-still/src/Root.tsx
[ed-transition]: https://github.com/mifi/editly/blob/dc46674052eacd15ef6e0f563a58eb378b3804ad/src/transition.ts
[ed-index]: https://github.com/mifi/editly/blob/dc46674052eacd15ef6e0f563a58eb378b3804ad/src/index.ts
[ed-sources]: https://github.com/mifi/editly/blob/dc46674052eacd15ef6e0f563a58eb378b3804ad/src/sources/index.ts
[om-loader]: https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9e9e7ecbc7ad2f14a0c4988e39745/styles/playbook_loader.py
[om-style]: https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9e9e7ecbc7ad2f14a0c4988e39745/styles/flat-motion-graphics.yaml
[om-risk]: https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9e9e7ecbc7ad2f14a0c4988e39745/lib/slideshow_risk.py
[mc-scene]: https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/2d/src/lib/scenes/makeScene2D.ts
[mc-signal]: https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/core/src/signals/createSignal.ts
[mc-example]: https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/examples/src/scenes/transitions-second.tsx
[mc-slide]: https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/core/src/transitions/slideTransition.ts
