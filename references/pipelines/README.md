# OneVideo 管线开发总览

> 实现审计基线：`origin/main` `52beffe`。本文按职责拆解[开发总纲](../master-dev-plan.md)，不是新的制作档位或 CLI 阶段。以下「已有」表示代码/合同存在，不等于双画幅实片已验收；未勾选项是后续工作。本批只写文档。

主线：16:9 中文事实解说／纪录片，导演意图、声音导演按主线项目配置启用；9:16 是用同一事实、同一旁白重新构图和分页的独立交付，不是居中裁切。故事片与短片作压力样本；不能替代主线实片。仓库根 [`pipelines/`](../../pipelines) 是项目 manifest（如 documentary、shorts），与这里的六条开发管线不同。

| 开发管线 | 所有权 | 向下游交付 / 不接管 |
|---|---|---|
| [视频](video.md) | 选材技术链、媒体几何、景别、剪辑排程、画幅、代码场景 | `scenes`、`assets` 的视觉契约；不调配音、不定义过渡效果表现 |
| [滤镜／调色](grading.md) | 媒体节点色彩转换、LUT、分级 grade、预测/实帧一致性 | 可选 `grade/colorSpace/lut/colorBackend`；不调字幕、图卡或整片 |
| [特效](effects.md) | 转场视觉执行、视觉叠层、运动模糊、胶片质感 | `transitionIn/Out`、`scenes[].overlays`、`look`；不造证据、改正片边界或混音 |
| [字幕](captions.md) | 文字分行、词时消费、避让、内嵌与字幕轨 | `captions.items` 与 SRT/VTT/可选 ASS；不改测量声轨 |
| [声音](audio.md) | 配音、测时、选曲/SFX、声音导演、混音和封装 | WAV、行/词时间、`narration/music/sfx/soundDirection` 与切版 manifest/stems；不排画面 |
| [上游](upstream.md) | 选题、证据、提案、文案、镜头需求及正式分镜的人工交接 | 已签核的正式 `plan/` 产品与 core 新鲜度门；不渲染、不启动出片 |

## 数据流、时钟与依赖

制作类型：[代码＋素材 / Code + Footage](code-footage.md) 是单独可选的项目 manifest，沿用下列轨道边界。

片段用 storyboard 的 `type` 逐场选用；这是画面管线，不是根目录的整片制作 manifest：
[纸艺解说](paper-explainer.md)（纯代码）、[拼贴](collage.md)（代码 + 素材）、
[数据动画](data-animation.md)（纯代码）。同一纯代码样片可用纸艺和数据动画；
素材拼贴另作样片。三者均沿用 [分层画面](layers.md) 及 [交付渲染](../architecture.md#字幕声音画面如何扩展)。

1. 上游只交正式提案、证据、`script.json`、`storyboard.json` 与已批 `assets.json` 等 `plan/` 产品，旧工程亦可沿用手写路线。素材准备把受许可的媒体落到项目 `public/`；配音把 WAV 和实测 `plan/timings.json` 交编译。字幕、视频、音效可用旁白短语作作者 cue，不另立绝对时间轴。
2. [`compileTimeline`](../../cli/lib/timeline/compile.mjs) 统一编译 `plan/timeline.json`（`version: 1`；`fps/width/height/aspect/totalFrames/duration`）。场景画面使用全片帧 `from`、长度 `durationInFrames` 和场内秒 `cues` / `shots[].t`；字幕行 `start/end` 是全片秒，词与词卡以毫秒表达；声音按同一 cut 的时间定位，`soundDirection` 用帧区间。变体单独编译、保留切版身份。任何新增字段需写清产生者、读者、时钟/单位、缺省/关闭和老数据回退，不让层之间直接调用。
3. [`Video.tsx`](../../template/src/engine/Video.tsx) 依次组装 VisualTrack、AudioTracks、FilmLook、Captions、水印和 QcBounds。素材调色在 VisualTrack 内的媒体节点。成片的音频可由 CLI 外部母带封装，不改变模板职责。预览/成片探针产出证据，不能反写创作输入；发布/归档/播放站只消费交付物。

以[架构及依赖表](../architecture.md)与 [`architecture.test.mjs`](../../tests/architecture.test.mjs) 为准：仅 dispatcher 可导入命令；CLI 领域只循白名单，不导入模板；`shared/` 用 `// @ts-check` 的纯 ESM，测试只接受形如 `./[a-z]+.mjs` 的相对同层 import，不读文件或网络。模板按纯 engine → components → scenes → 独立轨 → Video → Root 自下而上，只由 Visuals 挂载场景；不加跨轨导入。上游领域不得互引、写项目文件、导入审批实现；下游只用正式 plan 与 core 通用状态，不读私有路径或上游提示词。

[片段质量评分与局部重试](fragment-quality.md) 在干净成片与已交付音频分轨上验收，不替代人工审批。

## 一次深做一条：派单顺序和停点

| 顺序 | 何时开下一步 |
|---|---|
| 0 · 冻结基准 | 恢复 [A1 P0](../phase-a-baseline/README.md) 与 Postman/C1 混剪；记录素材、音轨、时间线、参考帧、浏览器和中文字体，先证明能复跑。 |
| 1 · 视频 | 先稳住媒体、时钟、镜头和两个画幅，再交已冻结的镜头清单、关键帧和切点到调色。 |
| 2 · 滤镜／调色 | 用同一 cut 做关闭/开启与 CPU/WebGL 对照；媒体颜色和对比度证据收口后再交特效。 |
| 3 · 特效 | 固定已认可的镜头、色彩与声音，按叙事功能加转场与强调，不以更多效果代替信息推进。 |
| 4 · 字幕、声音、上游分别补验 | 三条均有既有实现，不重写；按各文档复核 G/B/U 剩余项。冻结音轨是前面视觉迭代的必要输入，不要求先做配音改造。全片 U6b/E/F 另做跨管线验收，不算并行深改。 |

一次 PR 只主责一个管线的一个阶段；各页阶段编号只在本页使用，跨线总账仍以总纲 A–G 和上游 U0–U6 为准。跨管线先定字段与夹具，再由下游字段所有者消费，不能为绕门禁顺手改另一层。每个阶段保留输入、版本和产物 hash、对口测试、反例、warn/fail/未覆盖与人工结论。代码 PR 至少跑 `npm test`、`npm run typecheck` 和 [架构检查](../../tests/architecture.test.mjs)。视觉/时序/声音有变化须在最终 PR head 重渲相关实帧或片段；保留前后对照与 [QC](../qc-thresholds.md)。真实浏览器用 `ONEVIDEO_RENDER_REGRESSION=1 node --test tests/render-regression.test.mjs`；有恢复后的 P0 副本再用 `node template/render-regression.mjs --p0-portrait <冻结副本>`。默认测试通过不表示条件回归已跑；机械门过后才由 mango 看／听，审批锁定实际版本，不自动签核、合入或分发。
