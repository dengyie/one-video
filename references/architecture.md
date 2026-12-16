# 代码架构

`cli/onevideo.mjs` 只做命令分发；`cli/commands/*` 是命令（读写项目文件、打印进度）；`cli/lib/<领域>/` 是可测试的逻辑，不打印、不读命令行参数。只有分发入口能引入命令模块；命令和领域模块都不能引入其他命令。比如 `build` 和单阶段命令共用素材、配音和配乐/音效的入口，由各领域处理准备工作。渲染在 `template/`（Remotion），它只读 `plan/timeline.json`。两边共用的几何与节奏模型在仓库根的 `shared/`，所以门控预测的就是渲染真正画出来的。

## 共享层（`shared/`）

最底层：纯函数 ESM（`// @ts-check` + JSDoc），只引同目录文件，不碰 node / react / remotion。模板经 `../../../shared/` 引入（tsconfig `allowJs` + `checkJs`），CLI 任意领域都可经 `../../../shared/` 引入。

| 文件 | 内容 | 谁在用 |
|---|---|---|
| `ease.mjs` | `clamp01` `lerp` `easeOut` `easeInOut` | 全部 |
| `actors.mjs` | 手绘动作采样、落地回弹、父子矩阵 | 模板 `components/Actors.tsx`；[分镜契约](pipelines/motion.md) |
| `effects.mjs` | 定时粒子的纯帧采样 | 模板 `components/SceneEffects.tsx`；[分层画面](pipelines/layers.md) |
| `camera.mjs` | 镜头轨：`viewAt`（含不出画钳制）、`cameraMoving`、`seenSpan` / `seenBox`（整段窗口里一直在画面内的部分）、`captionBand`、`viewTransform` `viewVelocity` `cutBetween` `farther` | 模板 `engine/camera.ts`、字幕带、layout / rhythm 门控 |
| `boxes.mjs` | 矩形：`meets` `area` `overlap` `shift` | 模板探针、`review/probe` `gates-layout` |
| `labels.mjs` | 地图标签排布：`textEms` `labelWidth` `inFrame` `clearOf` `placePinLabels` `visibleOnGlobe` `mapViewAt` | 模板 `scenes/Map.tsx`、`review/map-model` |
| `tableau.mjs` | 插画场景模型：`KINDS`（元素种类、默认值、景深）`elementAt`（关键帧插值、调色板交叉淡化、入场）`settledElement`（inherit 终态）`PALETTES` `paletteAt` `cameraAt` `layerView`（按景深分摊镜头的视差）`cameraMoving` `waveY` `bandFor`（海面分层、船骑哪层浪）`flashAt` `boltPath` `lampLevel` `hash` `noise`；内陆：`ridgeTop` `ridgeDepth`（山脊分层与各层景深）`treeRow` `townBlocks` `windowOn`（亮窗阈值，`lit` 单调点亮）；几何：`SOLID` `BODIES`（可被 `on` 引用：实体 + town / trees）`elementGeometry`（实体的框与具名锚点 base/gallery/lamp/head…）`STAGE_ASPECT` `stageOf`（窄画幅看的是 16:9 舞台：返回舞台宽和横向放大 `kx`）`onScreen` `boxOnScreen` `cameraFor`（视差反解：让某点落在画面某处的镜头）`zoomToFit`（这四个都收 `kx`） `insideShare` `horizonAt`（海平线，无海时取山脚）`stateAt`（元素在 t 时刻的状态，`follow` 山脊的元素按当时的脊线重算 y；模板、framing 门控、编译几何共用）| 模板 `scenes/Tableau.tsx`、`timeline/props` `compile`（inherit）`tableau`（on 引用）、`review/gates-tableau` |
| `reveal.mjs` | 出现时刻：`PACE` `paceOf` `revealAt`（具名 cue 优先，否则在前 55% 错开）`cueOr` | 模板 `engine/context` `motion`、`review/map-model` `gates-layout` |

改这里的任何公式，渲染和门控同时变；`tests/shared.test.mjs` 是它们的单测。

## 模板分层（`template/src/`）

```
engine/{types,motion,format,camera,probe}   纯模块：只引 ./types 与 shared/，不引 react / remotion
engine/*（其余） · components/              → 纯模块；components 不引 scenes
scenes/                                     → engine, components
engine/{Captions,Audio,Visuals}             独立渲染层；只有 Visuals 挂场景
engine/Video                               只做合成，由 Root 引用
```

`../../../` 只许指向 `shared/`（`demo.ts` 引 `styles/` 例外）。由 `tests/architecture.test.mjs` 守住。

[片段管线](pipelines/README.md)由 `timeline/fragments.mjs` 按 storyboard 场景类型选择风格类别、主题和入场时间。场景内容与专用背景由 `scenes/index.ts` 注册，`Visuals` 沿用现有分层绘制；不另设成片、声音或字幕入口。

抠图在 `cli/lib/assets/cutout.mjs` 生成缓存 PNG；时间轴把源素材的贴纸衍生图解析为叠层的 `cutout`。模板的 `components/CutoutSticker` 只消费这一契约，在既有叠层绘制，不读素材清单，也不访问模型。布局门与模板复用 `shared/sticker.mjs` 的尺寸。

[镜头画面源](pipelines/shot-visual-sources.md)在 CLI 的 assets 领域准备；时间轴将选中的本地素材编译为 footage 场景内的逐帧切换轨，渲染层不访问生成模型。

`engine/QcBounds` 是独立的采样层。成片采样在 `data-probe="frame"` 内测量标记为 `data-qc-overlay` 的叠层（字幕和水印）；预览采样由 `engine/ContrastProbe` 测量 DOM 文字，并为仅含背景的静帧隐藏文字墨迹。两者都不读取字幕、音频或画面层的实现。对比度判定在 `cli/lib/review/contrast.mjs`；预览命令负责通过 `vision/screen` 读取背景像素。

项目的制作档位、运行时锁、provider 选择和成本账本属于 CLI 控制层，不进入模板或时间轴。见[制作编排](production-orchestration.md)。

各领域如何通过 v1 时间线交接、按哪条管线派单及如何分别验收，见[管线开发总览](pipelines/README.md)；这里的依赖表与架构测试仍是边界准绳。

## 领域模块（`cli/lib/`）

| 目录 | 管什么 | 主要入口 |
|---|---|---|
| `core/` | 项目加载与路径、参数解析、HTTP（重试、密钥）、ffmpeg、JSON Schema、阶段状态、文本度量（视觉宽度、朗读音节、读音规则、数字提取）、重活派发到 worker（`ONEVIDEO_WORKERS`）、授权白名单（门控与检索共用） | `project.mjs` `http.mjs` `ffmpeg.mjs` `text.mjs` `worker.mjs` `license.mjs` |
| `captions/` | 字幕：旁白切行（`splitLines` `sceneLines` `captionMaxChars`）、字幕带位置与主体避让（`captionBand` `placeCaptions`）、SRT/VTT（`toSrt` `toVtt`）、可选 ASS（`optionalAssTracks`，从标准 cue 与共享版式导出）、宽度门禁（`captionGate`） | `index.mjs` |
| `voice/` | 配音：TTS 请求、按停顿对齐字幕行、合成后变速（`tts.tempo`：`"auto"` 按各场景实测语速取一个倍率，把最慢的场景拉进 rate 区间，只进时间轴哈希、不动合成缓存）、响度归一；其他画幅的字幕时间（`variant.mjs`：同一段场景音频，窄画幅的短行按主时间轴的停顿与朗读占比重排，无需 key） | `tts.mjs` `variant.mjs` |
| `audio/` | WAV 读写、保音高变速（`timeStretch`，WSOLA）、响度、程序化音乐与音效、节拍检测 | `wav` `loudness` `synth` `beats` |
| `soundtrack/` | 旧版 `music` 的音乐与音效准备，以及剪辑的节拍网格准备 | `index.mjs` |
| `library/` | 本地素材库（音效 / Lottie / 配方）、图标、国家地图 | `catalog` `icons` `geo` |
| `llm/` | 模型客户端：`ask`（文本 + 图片，JSON 回复解析、模型回退） | `client.mjs` |
| `prompts/` | 所有发给模型的提示词，一个提示词一个纯函数（数据进、字符串出） | `index.mjs` |
| `topic/` | v1 选题 brief、假设性候选、稳定排序与淘汰理由；不检索来源或素材，不选赢家 | `index.mjs` |
| `research/` | 公开正文获取、事实/冲突对照、证据索引及提案草案；不检索视觉素材、不签核 | `index.mjs` |
| `script/` | 中文旁白编排、逐句 U2 证据绑定与节奏估算；不合成、不签核 | `index.mjs` |
| `generate/` | 生图（多 take + 视觉挑选）、生视频（提交 / 轮询 / 质检截取）、共用配置与模型回退 | `index.mjs` |
| `assets/` | 素材来源（NASA / Wikimedia / Openverse / Pexels 搜索与排序）、按场景推荐候选（`suggest.mjs`：检索词 → 检索 → 排序 → 清单条目）、取素材（`fetchAsset`）、媒体文件（剪片、帧序列、深度 / 亮度图路径） | `index.mjs` |
| `fragments/` | 片段管线注册表、样式和跨段世界连续性验证，组装分镜；输入的 schema、场次归属与顺序、资产归属由 `core/fragment-inputs.mjs` 验证，供审批、媒体准备和缓存共用 | `registry.mjs` `load.mjs` |
| `vision/` | 画面分析：深度主体与对比度、屏幕检测、UI 截图（自起 Chrome）、联系表、成片 QC | `subject` `screen` `capture` `sheet` `qc` |
| `timeline/` | 时间线编译：`compile.mjs` 编排，各道工序分文件——`cues`（短语 / 节拍定时）、`transitions`（同一世界 inherit 默认溶解，`REFRAMING` 供 rhythm 门控）、`tableau`（`on` 引用：元素站到锚点、镜头对准元素，在 inherit 和定时之后解析；`on` 一片 `hills` 时 `onRidge` 把元素立在第 k 道脊线上并写 `follow: {id,k,dy}`；窄画幅时 `reframe` 把手写 x 的镜头键横移到主体上：落定时刻选保留集合，到下一键走到一半为止逐点采样取交集，再在区间内挑切掉别的实体最少的位置；`props` 把镜头键按时间排序）、`sfx`、`shots`（镜头轨、硬切、音乐偏移）、`props`（画布 / 设备等的内部时间）、`anchors`（叠层锚点）、`credits`、`events`（画面变化时刻，rhythm 门控与 look 复核共用）、`aspect`（`withAspect`：同一剪辑透过另一画幅看的项目——独立的 timeline / timings / 配音目录） | `index.mjs` |
| `review/` | 门禁与 `checkProject` 汇总，`fixPlan` 套用门控自带修法。`gates.mjs` 只是汇总出口，门禁按关注点分文件：`issue`（问题结构、阈值默认值）、`gates-plan`（schema、数字、分镜、drawn（纯代码项目不得引用素材）、cue、timings、语速（偏离时点名最偏的一句和 `tts.style` 修法）、素材、时长预算（timeline 编译后按实测时长，之前按音节估算））、`gates-pacing`（开场、节奏、设备停留、问题、回声）、`gates-layout`（贴纸 / 大字排版、密度）、`gates-tableau`（framing：镜头静止时实体被画框切掉（窄画幅按舞台窗口 `kx` 量）；grounding：灯塔 / 小屋 / 人 / 火的底边与悬崖顶同高同景深却越过崖边，悬在海上，修法改分镜里定义它的那一场的 x）、`map-model`（地图钉、标签的预测框，基于 `shared/labels`） | `gates.mjs` `check.mjs` `fixes.mjs` `reveals.mjs`（旁白数字 → 图表元素 cue）`probe.mjs`（stills 实测：贴纸挡字、文字出画——镜头运动中的帧不报出画） |
| `publish/` | 发布包（章节、致谢、简介）、交接页、渲染版本记录 | `kit` `handoff` `renders` |
| `archive/` | 归档到 MangoDrive（OpenList REST）：上传、回读校验 sha256、`plan/archive.json` 记录、裁剪旧渲染、恢复；地址与账号只从环境变量读 | `index.mjs` `drive.mjs` |

主片交付以版本 MP4 为准：渲染日志在交付混音完成后记录 SHA-256，QC 验证同版成片与时间线并将内容摘要写进审片报告；发布只消费当前签核的版本并在发布清单中保留 SHA-256，不能用主片别名或大小/修改时间替代。

开启 `directorIntent` 时，提案把导演意图和事实底稿纳入现有审批哈希。脚本的 fact ID 与分镜 shot evidence 由写稿阶段的 `review/gates-intent.mjs` 检查；原始证据文本不进入模板、音轨或字幕管线。

开启 `soundDirection` 时，`soundtrack/` 负责准备 BGM：优先使用已选音轨，否则从本地可用的音乐库按情绪选择，再回退到程序化音乐。选择记录在 `plan/music-selection.json`，供审片和混音复用。`timeline/rhythm.mjs` 在实测旁白和分镜时长约束内匹配节拍。编译画面事件时同步产出帧精度的 `accents`，SFX 从同一事件取时间，不另行吸附。字幕和配音只读取编译后的场景时间，不读取声音计划。

声音方向还以脚本 beat、证据字段、场景类型、cue 帧和实测旁白调用 `audio/direction.mjs`。SFX 放置先使用计划筛选、压低和截断候选，之后才解析库音；Remotion 声音层和外部混音分别从时间线、音轨快照读取同一计划，经 `shared/music-envelope.mjs` 应用 BGM 包络。

### 片段模式

有 `plan/blueprint.json` 或显式 `mode: "fragmented"` 才启用；旧项目继续读取根分镜与资产清单。蓝图和脚本一起审批；分镜审批绑定各段分镜、元数据和共享/局部资产清单。片段的样式、素材策略和背景状态由各段负责，编译后共用一条帧/采样时间轴、节拍网格、字幕和干净母版交付流程。模板不读蓝图，不拼接片段 MP4。

- `onevideo fragment validate <id>` / `fragment preview <id>` 只处理目标段的分镜；预览图在 `out/stills/<id>/`，不代表全片交界。继承前段世界的成片效果须用 `fragment render <id>` 检查。
- `onevideo fragment render <id>`（或 `render --fragment <id>`）从全片渲染包含首尾的帧区间。主画幅别名为 `out/<name>.fragment-<id>[.draft].mp4`，版本和音轨依据 `out/renders.json`；指定画幅时文件名另加 `.9x16` 等。它不替换主片或通用 `.part.mp4`，即使全片只有一段。
- `onevideo fragment list --json` 给出 `rangeStatus`；仅当缓存时间线来源与当前文件（含旁白时间、音乐与节拍）一致时显示帧区间。旧缓存或变更后执行 `onevideo timeline` 刷新。
- 支持 `pure-code` 与 `code-footage` 的混编、连续或分节床乐、桥接转场与音效。分节声源由 `soundtrack/` 准备，`audio/section-music.mjs` 按统一时钟合成单一床乐。视觉轨仅消费场景已编译的交叠和卡片元数据；章节卡留在干净母版，字幕仍独立。主题回环机位检查仍待实现；`paper-explainer` 的专用开发标为 Phase 4 planned。片段模式不支持 upstream。见[片段架构设计](fragment-architecture-design.md)。
- 有节拍网格时，片段默认在下一小节起拍交接：完整保留旁白，尾镜等到起拍才交棒，后续片段整体顺延；片内切点另由 `beats.scenes` 控制。`beats.fragments: "beat"` 可改为逐拍，`false` 可关闭；片段首镜可用 `snap: false` 取消该交接的对拍。片头仍从第 0 帧开始，轨道开头可以有弱起；分节床乐的交接以出段曲目的网格为准。
- 未指定转场时，编译器按两侧镜头和片段设计交接：有横移或升镜就顺势推入（1 拍），能量上升至少两级时改用甩镜（¾ 拍）；前镜头向前推时穿入主体（1½ 拍）；风格或镜头类型切换时向上擦入新主题（1 拍）。延续同一画布、绘景或设备时保留画面主体，只做半拍柔接。其余同风格交接用推入，能量上升时用短促的冲击变焦。
- 自动交接在剪辑拍触发匹配的扫声或点音，不重启 BGM；自动配乐停顿避开交叠窗口（来源阅读仍保持静音）。交接按局部拍长计算并受镜头重叠上限约束；没有节拍网格时不强移剪辑点，以 80 BPM 计算时长。可在蓝图的 `bridgeOut` 覆盖 `transition`、`durationBeats`、`sfx`（`null` 静音）；分镜入/出场优先于蓝图转场，分镜叙事意图优先于自动选择。

## 依赖方向

预览签核绑定 `plan/preview.json` 中的 SHA-256 输入及审片图清单：编译时间线、实际引用的画面素材/衍生序列和音轨，以及预览 still / contact sheet。签核、复用和主片渲染检查当前文件；同路径替换或删除也使预览过期。旧预览没有清单时需要重新预览及签核。

自下而上分层，只往下引用（实测 import 关系）：

```
shared                       （纯几何 / 节奏，无依赖；模板与任意领域都可引）
prompts                      （纯字符串，无依赖）
core                         （无领域依赖）
llm · audio · vision         → core
topic                        → core, llm, prompts
research                     → core, llm, prompts
script                       → core, llm, prompts
library                      → audio, core
captions                     → vision, core
voice                        → captions, audio, core
generate                     → prompts, llm, vision, assets/media, core
assets                       → generate, llm, prompts, vision, core
fragments                    → core
timeline                     → captions, vision, library, audio, assets, fragments, core
review                       → timeline, captions, voice, library, fragments, core
publish                      → review, timeline, captions, voice, core
soundtrack                   → audio, core, library, review, timeline
archive                      → core
commands                     → 以上任意
```

- 这张表由 `tests/architecture.test.mjs` 守住：新领域、越层引用、分发入口 `cli/onevideo.mjs` 以外对命令模块的引用、`cli/lib/` 下的散文件都会让测试失败。领域检查覆盖嵌套文件并按实际解析路径判定。
- `assets` 与 `generate` 互相用到，但只在文件层单向：`assets/fetch.mjs` → `generate/`，`generate/video.mjs` → `assets/media.mjs`，没有循环。
- 领域之外从 `index.mjs` 引入；领域内部、或需要避免循环时，直接引具体文件（如 `generate/video.mjs` 引 `assets/media.mjs`，而不是 `assets/index.mjs`）。
- 加一个提示词：在 `prompts/` 新建 `<名字>.mjs` 导出构造函数，加进 `prompts/index.mjs`，调用方 `ask({ prompt: xxxPrompt({...}) })`。
- 加一个检索站点：在 `assets/sources.mjs` 的 `PROVIDERS` 登记。
- 时间线新工序：在 `timeline/` 加文件，导出纯函数，由 `compile.mjs` 调用，并加进 `timeline/index.mjs`。

### 上游边界（U0–U4）

U0 提供合同与 core 检查，U1 启用 `topic/`，U2 启用 `research/`，U3 启用 `script/`，U4 启用 `shotplan/`。上游领域只依赖 `core/llm/prompts` 和纯 `shared/`，不得互引、读取 `assets/` 或 `generate/`、导入审批状态或直接操作项目文件。唯一命令入口仍是 `onevideo.mjs`；`commands/upstream.mjs` 负责编排、用 core 原子应用选择（不签核），在命令边界调用现有 review 门禁校验正式投影。下游只消费既有 plan 产物与 `core/state.mjs` 通用新鲜度门，不能引用上游生成实现、专用状态实现或原始缓存。渲染器不读取这些 sidecar。

启用须在支持的非虚构 `documentary` / `data-explainer` 项目开启 `directorIntent` 并声明 `upstream: { "version": 1, "projectId": "<稳定的唯一标识>" }`。复制到另一项目不重用该标识；移动同一项目保留它。不声明该对象则沿用旧配置、状态、审批产品和哈希。

| 数据 | 位置 / 访问与权限 |
|---|---|
| 应用分支 | `plan/upstream/<stage>.inputs.json`（v1），topic 和 shots 正式产物同目录，其他正式产物沿用 `plan/` 接口。索引只记录已选输入和产物的相对路径、原字节 SHA-256，以及候选制作时的目标基线。可归档证据可引用 `plan/upstream/evidence/`；不要把无权再分发的原文放在可归档目录。 |
| 候选及冻结响应 | `plan/upstream/candidates/<runId>/` 存候选、v1 run 和输入清单；合法冻结的响应及原始缓存放在 `.onevideo/upstream/runs/<runId>/`，不默认归档。请求指纹须剔除凭据，记录实际提供方/模型、回退、查询、时间及支持的参数。导出只接受有再分发许可的内容；不能合法冻结所需内容则标 `incomplete` 并说明人工复查原因。 |
| 人工审批 | 仅现有审批入口经 core 写 `state.json`，生成、重放、应用均不签核。历史产品哈希仍是按路径及原字节计算的截短 SHA-1；已启用项目的正式审批额外绑定选中索引。 |

运行记录区分待选择、阻断、拒绝。apply 前须核对项目、版本、输入、产物与基线，不能覆盖手改内容；可以用相同字节重新导入后重审。选择链为 topic → research → proposal/intent → script → shots → storyboard，正式 storyboard 另绑定 assets；无当前审批的前置阶段是停点。未选候选不参与审批。改素材锁不会使研究或脚本审批失效。

U4 的 `approve assets` 另外记录本地素材原字节 SHA-256；正式分镜只绑定选用的素材字节，无需把媒体复制到冻结包。分镜应用、后续查询和签核会检查所选文件及其审批快照。`fix` 在启用工程只允许 dry run；`fix --apply` 不能旁路已应用分镜的输入索引。旧工程不变。

原始文件按字节哈希；语义投影按 UTF-8 JSON（对象键用 JS 字符串顺序排列，数组顺序保留）计算 SHA-256。重放只读合法冻结数据，核对身份、版本、请求指纹、冻结输入、响应和投影哈希，不重新调用提供方。缓存命中还需当前输入与原基线相同，且结论为待选择；同路径换字节、缺件、错版本或重放不完整均为 miss。新外呼不是重放。U1 只支持通过成本账本授权的一次 LLM 请求；来源文本一律当作不可信数据。

U2 不调用模型或搜索服务。只有明确标注免费公开且允许使用的纯文本原文可以外呼；重复、不同口径或截止日期的记录由确定性规则对照，不能靠模型打分提升信任。Research 的选中清单绑定 `plan/upstream/evidence/<runId>.json` 与实际用到的本地快照哈希；短引文可以进入归档，原始快照不进入默认归档。恢复时如缺少受许可的本地快照，须先按原字节恢复该输入，才能恢复上游新鲜度。

项目级写锁 `.onevideo/upstream/write.lock` 串行化应用和审批。先在锁内验证依赖与基线，再落 `plan/upstream/pending.json`，逐个原子替换产品，最后发布选中索引并清除 pending，再释放锁。拒绝不改正式文件；若写到一半失败，pending 保留，状态与签核可诊断地阻断，旧签核记录不被重写。不能按时间强拆锁或跳过 pending；确认无写进程后，先按日志的基线从可信副本核对并恢复整套旧文件和索引，再移除遗留的 pending、临时文件与锁。不能恢复时保留阻断等待人工复查。

U5 的 `upstream plan` / `upstream next` 从 core 读取当前审批与输入指纹，并在命令边界核对可重用候选。只有指定 `next --execute <stage>` 才制作一个候选；需要网络时还须显式 `--allow-network`，付费另受成本账本约束。分派前与 worker 自身的 CLI 入口使用同一 core 阻断：已审稿可选材，正式下游准备及出片须有当期已审分镜。绑定私有来源快照的项目在本机运行；其他启用项目分派时排除私有缓存。 `build --plan` 显示阻断但不执行，`validate` 仍可审草案。详见[操作与交接手册](upstream-production.md)。

## 字幕、声音、画面如何扩展

三层通过 v1 时间线合成，不需要彼此调用渲染器。声音导演计划是可选的时间线字段；分镜格式没有改变。

交付渲染始终输出净版主片（场景画面、全片调色和原有音轨，不烧录字幕和水印）。`render --with-overlays` 或项目配置 `render.withOverlays: true` 用同一时间线、画幅与帧范围额外输出 `.with-overlays.mp4`；版本号、主片别名、审批与发布仍以净版为准。CLI 只在单次渲染的 Remotion props 里传入 `cleanMaster`，不修改编译时间线、字幕避让、音轨清单或发布用字幕。组合根 `engine/Video.tsx` 只负责挂载各层：`engine/DeliveryOverlays.tsx` 单独挂载字幕和水印，画面与声音不依赖它。Studio、stills 和预览继续显示配置的字幕和水印，供检查可选合成版。

- **字幕**：`captions/lines.mjs` 在宽度门限内优先按词组边界切分，显式编写的字幕行不变。`captions/compile.mjs` 用场景的实测行时间生成全片字幕（`start/end` 为秒）；项目可包含 `words: [{text, startMs, endMs}]`，使用全片毫秒时间、按朗读长度在该行的实测时间内估算，不是语音识别的实测词时间。时间轴编译可传入可用 WAV 的场景相对停顿，供字幕估算跳过前置静音和有标点的句中停顿；没有波形时继续在行内插值。各词的文本拼接为原行（保留标点与空格）。卡拉 OK 样式按词开始时间高亮；旧项目没有 `words` 时仍按行内字符推进。仅内嵌字幕的显示窗口有提前、短间隔衔接与限幅延长，且不跨场景；SRT/VTT 仍使用实测行时间。编译位置策略接收 `(scenes, items, layout)`，只标注字幕项目（默认 `layout.mjs` 的主体避让）；`engine/Captions.tsx` 的 `captionPosition` 把位置转为样式，`CAPTION_STYLES` 的每项接收字幕行、播放时间、朗读进度、淡入进度和主题，返回内容和可选底板样式。加新风格时同时登记 project schema 和播放器类型；加新位置时也需同步碰撞门禁使用的 `captionBand`。
- **声音**：`voice/providers.mjs` 按 `tts.protocol` 选择适配器。新协议接收文本与 TTS 配置、返回 WAV，并在 project schema 登记；拼接、停顿对齐、变速与响度仍由 `voice/tts.mjs` 负责。`audio/music.mjs` 的音乐源提供 `prepare(project, args, pre)`、`src(config)`、`credit(config)`；新源将音频写入 `public/`，可在旁边写节拍缓存，编译和渲染无需知道来源。现有程序作曲和手动提供/下载的歌曲走同一轨道。`engine/Audio.tsx` 的 `AUDIO_TRACKS` 独立挂载旁白、音乐和音效，并保留分轨渲染。
- **画面**：`assets/fetch.mjs` 的 `VISUAL_SOURCES` 按素材匹配和获取；新来源实现 `matches(item)` 与 `fetch(item, context)`，返回带本地 `file`、`kind` 与授权信息的条目，或返回 `null` 交给下一来源。新生成后端放在 `generate/`（复用 `genConfig` / `firstModel`）。`assets/compile.mjs` 按场景解析引用，统一写入 `timeline.assets`，所以同一剪辑可以从现有视频切到图片或 AI 生成图，不需要为生成图另造场景类型。新场景类型在 storyboard schema 与 `template/src/scenes/index.ts` 的 `SCENES` 登记；`engine/Visuals.tsx` 独立应用镜头与转场。

可选 `word-cards` 样式只在字幕行内生成展示页（`pages`），不改语音切分、SRT/VTT 或布局输入；见 [字幕 V2 设计](captions.md)。

## 播放站（`web/`）

`npm run web:deploy` = `web/deploy.mjs`：先跑 `web/sync.mjs` 生成目录，再对站点文件和 Worker 代码求哈希，与上次部署（`web/.wrangler/deployed.sha256`）相同就跳过，不同才 `wrangler deploy`（Worker `onevideo-web`，静态资源 `web/site/`，`/v/*`、`/w/*`、`/feed.xml`、`/sitemap.xml`、`/robots.txt` 先过 `worker.mjs`）；`--force` 强制部署。发布节点上 `onevideo-web.timer` 每 10 分钟跑一次，`onevideo publish` 之后几分钟上站，节点之间不用手工搬文件。

| 文件 | 内容 |
|---|---|
| `sync.mjs` | 命令入口：选来源、写 `videos.json`、清掉下架的目录。**drive**（配了 `ONEVIDEO_DRIVE_*` 时默认）交给 `catalog.mjs`。**host**（`ONEVIDEO_WEB_FROM=host`）：从本机或 `ONEVIDEO_HOST` 上的项目复制，成片走静态资源，超 25 MiB 让同步失败 |
| `catalog.mjs` | `driveCatalogue({ drive, root, vdir, previous })`：列出 MangoDrive 根目录下的项目，读 `plan/archive.json`，记录里有 `plan/publish.json` 的才上站；`publish.json` 的 `video`（成片对应的版本文件，如 `out/versions/v4.mp4`）留在 Drive 上由 Worker 播放时拉取，海报 `poster`、字幕、简介下载进 `vdir/<slug>/`，全部按归档记录的 sha256 校验（`.synced` 戳相同则不重下）；日期取 `publish.rendered`；`publish.renditions` 里已上传（记录里有 sha）的分档按高度降序列进条目的 `renditions`（`q`、`height`、`kbps` 峰值、`size`、`video: v/<slug>/video-<q>.mp4?v=<sha12>`、`drive`）；单个项目出错（上传中途、网络）保留 `previous` 里的条目。`drive` 可注入，`tests/web-catalog.test.mjs` 用假 Drive 测 |
| `deploy.mjs` | sync + 变更检测 + 部署，可放进 timer |
| `drive.mjs` | 纯 fetch：`DriveLink`（登录、签名直链缓存 5 分钟、token 过期重登；直链按文件签名，约 30 小时有效，支持 Range、`Access-Control-Allow-Origin: *`）、`directVideo`（302 到签名直链，`Cache-Control: private, max-age=300`，字节由 Drive 直接给浏览器）、`proxyVideo`（`?via=edge` 中转：透传 Range → 206/416，签名失效换链重试一次，Drive 出错 502；GET 时后台把整片灌进边缘缓存，≤200 MiB）。Worker 与 `tests/web-drive.test.mjs` 共用 |
| `worker.mjs` | `/v/<slug>/video.mp4`（或分档 `/v/<slug>/video-<q>.mp4`，只认 `videos.json` 该条 `renditions` 里列出的）且已部署 `videos.json` 里该 slug 是 `source: "drive"` → 按条目的 `drive` 路径 302 到 Drive 直链（`directVideo`）；带 `?via=edge` 时先查边缘缓存，否则 `proxyVideo` 中转；`/w/<slug>` → `share.mjs` 改写的播放页（未知 slug 404）；其余走静态资源（边缘缓存补 206） |
| `share.mjs` | 分享页：`/w/<slug>` 是 `site/index.html` 换上该视频的 `<title>`、description、Open Graph / Twitter 标签（海报、成片绝对地址、时长），贴进聊天能展开成视频卡片。纯字符串替换，`tests/web-share.test.mjs` 测。播放页按路径导航（`pushState`），旧链接 `/#slug@t` 仍可用 |
| `feed.mjs` | `/feed.xml`（RSS 2.0：成片 enclosure、Media RSS 缩略图，guid = 分享页）、`/sitemap.xml`（首页 + 各分享页，Google video sitemap 标签）、`/robots.txt`（指向 sitemap；Cloudflare 区域的托管 robots 内容会被拼在前面）。按请求的 origin 从已部署 `videos.json` 现算，`tests/web-feed.test.mjs` 测 |
| `secrets.mjs` | 把 `ONEVIDEO_DRIVE_USER/PASS` 和公网 API（`ONEVIDEO_WEB_DRIVE_URL`，默认 `https://api-drive.mangoqwq.com/api`）写成 Worker secret（`wrangler secret bulk`，经 stdin，不打印不落盘）；改密码后重跑 |

Drive 成片默认由浏览器直连 MangoDrive 播放（站点只发一次 302）；直链失败（网络到不了 Drive、签名被吊销）时播放页在 `<source>` 的 error 上改用 `?via=edge` 重载一次，保留进度和播放状态。代价：成片走直链时不经 Cloudflare 边缘缓存，离 Drive 远的观众首字节和吞吐取决于 Drive 出口（新加坡节点实测：直连 1 MB 约 0.9–1.5s，热缓存中转约 0.15s）；网页分档另有 zone 级缓存规则（见下段）。

播放器下方「文稿」面板：取 `captions.vtt` 用 `site/vtt.mjs`（`parseVtt` / `cueAt`，`tests/web-vtt.test.mjs` 测）解析，按章节分组，跟随播放高亮、点句跳转、站内搜索高亮。

播放页在 `localStorage`（`onevideo:pos:<slug>`）记每个视频看到哪（10s 到结尾前 15s 之间），回来时续播并给「从头播放」；`?t=` 链接优先。

Worker 只为 `videos.json` 列出的路径签链 / 中转，不接受任意 Drive 路径。`web/site/.assetsignore` 排除点文件（同步戳 `.synced`、`.publish.json`）和 `description.txt`（已内联进 `videos.json`）。

**网页分档与自适应播放**：`publish` 末尾由 `cli/lib/publish/web.mjs` 把成片转成 1080p/720p/480p（不超原片高度；H.264 CRF + `maxrate` 封顶 2400k/1100k/420k，音频 128k/96k/64k；GOP 固定 2s，`-sc_threshold 0`；`+faststart`）→ `out/publish/web-<q>.mp4`，比成片新则跳过，写进 `publish.json` 的 `renditions`，随 kit 归档。`--no-web` 不出分档；`publish --web-only` 只给 `publish.json` 已发布的那版成片补分档并归档，不重建 kit、不需要重新审批（老项目回填用）。播放页 `web/site/abr.mjs`（`tests/web-abr.test.mjs`）选档：手选的画质 > 本浏览器上次测得的吞吐（`onevideo:bw`，7 天内）> 720p（`navigator.connection` 只能往下调，Save-Data 直接最低档）；播放中每秒按缓冲增长 × 该档平均码率（size×8/时长）估吞吐，缓冲不足 6s 且增长慢于播放、或卡顿超过 3s 就降档（至少一档，8s 冷却），并记住估值。前跳超出缓冲且按当前速度补不上时整段重载到目标位置——Chrome 对 2 MB 内的前跳会等在途下载而不是发新 Range，低码率档上就是几十秒。画质菜单：自动 / 各档 / 原画；下载仍是成片。字节始终由浏览器直连 Drive（Worker 只发 302）。

**分档的 CF 缓存**（zone `mangoqwq.com` 缓存规则，不在本仓库）：`api-drive.mangoqwq.com` 上 `/p/GooglePool-Secure/Apps/onevideo/**/out/publish/web-*.mp4` 缓存键去掉全部查询参数（签名 `sign` 每次 fs/get 都变，带进键就每个新链接都穿透源站），边缘 TTL 4h 覆盖源站、4xx/5xx 不缓存。效果：同一机房第二个观众起命中（本机代理链路 MISS ~38 KB/s → HIT 94–138 KB/s）。取舍：分档在某机房缓存后，不带签名也能取到（本来就是公开播放的内容）；成片、版本、kit 其他文件不在规则内，仍要签名。坑：冷文件第一次被**无效/过期签名**（401）访问后，该机房对这个键会一直标成 BYPASS（实测 45 分钟以上不恢复，按 URL purge 也清不掉；之后有效签名也不缓存，但照常播放，等于退回没有规则时）；签名 30h 有效，正常观众只有隔天恢复旧标签页才会碰到。回滚：删掉这条规则。

**发布链路**：渲染节点 `onevideo publish` → 写 `plan/publish.json`（`video`、`poster`）和 `out/publish/poster.jpg` → 自动 `archive` 到 Drive → 发布节点的 timer 从 Drive 同步并部署。**一个项目只归一台机器**：归档记录写 `host`，别的机器上的副本 `archive` 时被拒（`archive --all` 跳过并报出），换机器用 `archive --takeover`。
