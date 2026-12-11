# OneVideo 开发总纲：从中文事实解说到可审可发的成片

> 审计基线：`origin/main` `f65c98b`（含 PR #115）。本文是剩余工作的统一清单；[原分阶段路线图](phased-dev-roadmap.md)保留 P0–P4 的设计和交付历史。下文完成项表示仓库已有实现或夹具，不表示已通过真实成片的人工验收。延期项也列为 TODO，但不进入当前交付门槛。

后续选题、事实底稿、脚本与分镜自动化，以及剩余成片验收，见[上游制作分阶段开发计划](upstream-dev-plan.md)。

按管线派单从[管线开发总览](pipelines/README.md)开始：[视频](pipelines/video.md)、[滤镜／调色](pipelines/grading.md)、[特效](pipelines/effects.md)、[字幕](pipelines/captions.md)、[声音](pipelines/audio.md)、[上游](pipelines/upstream.md)。先完成各线设计，再一次深做一条；本文 A–G 仍是跨管线交付与结项清单。

## 目标与交付顺序

主线是 **16:9 中文事实解说 / 纪录片**：用证据讲清楚一件事，实拍与档案为主，按镜头需要混用照片、AI 插画、AI 视频和代码图表，有清晰的普通话、适量的配乐与音效、可读的字幕和完整的出处。**9:16** 是第二条交付线：忠于同一事实和声轨，重新构图和分页，独立验收；不是把横版中心裁一刀。横竖分别保留制作输入、渲染和审阅证据。内容模板见 [documentary](../pipelines/documentary.json)、[data-explainer](../pipelines/data-explainer.json)、[shorts](../pipelines/shorts.json)；graphics/promo 继续独立维护，不拿它们替代事实解说验收。

| 顺序 | 工作包 | 依赖与可并行关系 |
|---|---|---|
| A | 冻结输入、回归环境与事实基准 | 先定版本和证据契约；环境与 B/C 的设计可并行。 |
| B | 旁白、字幕、配乐、音效、声音导演及混音 | 先固定旁白测量，再做字幕和声轨验收；BGM/SFX 可各自准备。 |
| C | 混合视觉选材、主题、调色、镜头与转场 | 先选有依据的镜头再编排；与 B 并行，不另起音视频时钟。 |
| D | 竖屏专项 | 依赖 A 的固定环境及 B/C 的横屏合同；D1–D3 可分 PR。 |
| E | 渲染、机械 QC 与人工审片 | 横版不等竖屏修复即可初验；双画幅验收要等 D。 |
| F | 发布包、归档、交付与来源追溯 | 可提前用夹具设计；对真实成片发布须等 E 且许可通过。 |
| G | 延期能力 | 按具体需求先立设计，不与主线抢跑；历史盲评依赖版权清关。 |

每个工作包可独立派单、验证和审阅；mango 审阅合入。新配置显式启用，旧项目及已编译的旧时间线不得被要求迁移；未启用的新行为不能改变既有编译产物、画面或声音。**自动化仅执行人启动且授权的步骤；自主出片、自动应用审片意见并重渲染的循环保持停止。** 不提交临时帧、字体、源媒体、配音或成片。参见[原路线图 §1](phased-dev-roadmap.md#1-目标与跨阶段约束)、[制作编排](production-orchestration.md)及[人工审片](../stages/review.md)。

## 流水线与所有权

| 层 / 边界 | 输入 → 产物；谁负责 |
|---|---|
| 内容与编辑 | 选题和事实材料 → `research.json`、`proposal.md` / 可选 `intent.json`、`script.json`、`assets.json`、`storyboard.json`。按选定内容模板的顺序与人工签核办理；`build` 不代写或签核这些输入。见 [阶段规范](../stages)、[schema](../schemas)、[`build`](../cli/commands/render.mjs)。 |
| 旁白 | [`voice/`](../cli/lib/voice) → WAV、`timings.json`、合成来源和校音记录。复用字幕行划分与既有对齐入口；按 WAV 实测停顿，不从渲染反推旁白，不让样式改变合成请求。 |
| 字幕 | [`captions/`](../cli/lib/captions) → 标准行、可选词卡与版式元数据、SRT/VTT；[`Captions.tsx`](../template/src/engine/Captions.tsx) 只呈现。字幕与画面碰撞由共享几何描述，不互引渲染组件；估算词时间不能称为实测。 |
| 声音 | [`soundtrack/`](../cli/lib/soundtrack) 串接独立准备；[`audio/`](../cli/lib/audio) 管音乐、音效策略、增益、响度、混音与封装；[`timeline/audio-manifest.mjs`](../cli/lib/timeline/audio-manifest.mjs) 记录切版的实际声源及放置。[`Audio.tsx`](../template/src/engine/Audio.tsx) 是 Remotion 播放层，不承担选曲、合成或发布。 |
| 视觉 | [`assets/`](../cli/lib/assets) 负责搜索、授权候选、剪切与落盘，[`generate/`](../cli/lib/generate) 负责生成与挑镜；[`styles/`](../styles)、[`library/recipes/`](../library/recipes) 是作者输入。[`Visuals.tsx`](../template/src/engine/Visuals.tsx) 唯一挂载场景，只消费已编译数据与本地素材，不检索、不做生成。 |
| 排程与渲染 | [`timeline/compile.mjs`](../cli/lib/timeline/compile.mjs) 合并领域产物和镜头/cue/画幅规则 → `timeline.json`；[`render.mjs`](../cli/commands/render.mjs) 编排准备、预览、渲染及母带交接；[`Video.tsx`](../template/src/engine/Video.tsx) 仅装配 VisualTrack、AudioTracks、FilmLook、Captions、水印及 QC 探针，不承担领域规则。 |
| 测量与交付 | [`review/`](../cli/lib/review) 做门禁、诊断和可审证据，[`vision/`](../cli/lib/vision) 读像素，命令层组装，报告不能反写编辑/混音输入。[`publish/`](../cli/lib/publish)、[`archive/`](../cli/lib/archive)、[`web/`](../web) 消费已验收的成片及元数据；网页转码不是第二个合成器。 |

遵守 [架构](architecture.md)和 [架构测试](../tests/architecture.test.mjs)的实际依赖方向：只有分发入口导入命令；跨域经现有数据接口。[`shared/`](../shared) 是无 Node/React/Remotion 依赖的纯 ESM 几何、排程和颜色数学底层。不要让字幕读音频实现、让视觉套字幕皮肤，或把调色滤镜放在组合根。新增接口优先落在已有所有者，schema、编译与消费层一并验证。

## A · 固定事实、样本与回归环境

验收证据与复跑步骤见 [Phase A 基准包](phase-a-baseline/README.md)。

- [x] **A0｜建立工程基准。** [P0 阿波罗十一号](../examples/p0-documentary/README.md)有 1920×1080/30 fps 工程、冻结输入说明及 [关键帧/哈希/QC 清单](../examples/p0-documentary/plan/baseline.json)；[P0 竖屏夹具](../tests/fixtures/p0-portrait/README.md)从已有旁白派生三个帧。P0 不是已清关的发布或盲评成片。另有 [mixed-source](../examples/mixed-source/README.md) 验证选材结构，[SpaceX Motion](../examples/spacex-motion)用于数据与节奏，[Field Journal](../examples/field-journal)用于插画及画幅复用，不能把示例存在视为验收完成。
- [x] **A1｜制作可复核的横、竖验收输入包。** 恢复 P0 副本的冻结媒体、语音和时序，核对来源与 SHA-256；记录 CLI 提交、OS、Node、Remotion、Chromium、FFmpeg、Noto Sans CJK 实际版本、渲染参数和帧号。保存验收制品的可访问位置，不重调 TTS、不把大文件纳入仓库。验收：第二人按 README 复用同一输入、固定帧号和画幅得到可比较报告，缺文件/授权/环境时标未覆盖，不用新素材伪造对照。
- [x] **A2｜收口 Postman 像素回归（原路线图 §8）。** [CI 的 render-example](../.github/workflows/ci.yml) 已在 Ubuntu 22.04 显式运行这一组；路线图记录的是 Devin VM 与当时 main 同分失败，不能据此说 CI 尚未接入或本次已复测。由 [`render-regression.mjs`](../template/render-regression.mjs) 管环境/基线，先对相同基线比较固定浏览器和字体下两次结果并取差图，定位跨环境漂移；若同环境仍有无意差异，先修根因。确需重建时人工确认预期差异后显式 `--write`，记录环境再确认现有门禁可用。验收：固定环境中 Postman 与竖幅夹具达到 [38 dB 规则](qc-thresholds.md#渲染回归)，受控破坏能报出对应帧；不靠调低阈值止血。
- [x] **A3｜把事实脚本的验收落到样片。** 按[数据规范](data-integrity.md)、[中文写作](writing-zh.md)和 [research](../stages/research.md)、[proposal](../stages/proposal.md)、[script](../stages/script.md) 编排开场问题→上下文→反转/揭示→结论。用 [`numbersGate`](../cli/lib/review/gates-plan.mjs) 查已登记数字，人工逐项核对来源、日期、单位、口径、引用与无法确定之处；分开记录相差几天与实际飞行时长。验收：关键事实可回查原始出处，图表/旁白/字幕/简介对同一数字不矛盾，不能用通过数字门禁替代事实核查。

## B · 声音与字幕各自闭环

- [x] **B0｜现有能力。** [`voice/tts.mjs`](../cli/lib/voice/tts.mjs) 管整片 provider、缓存和回退，[读音文档](tts-pronunciation.md)说明发音词典、逐行覆盖与独立转写。当前缺省是 **Fish 官方直连 `fish-s3` / `s3-pro-free`**（`FISH_AUDIO_API_KEY`），显式 `s3-pro` 才调用付费档；已有 Mango 配置兼容，P0 则显式使用 Mango relay 的 `s3-pro`。Qwen3 本地回退需提供合规参考 WAV 和逐字稿，不能假定每个工程均已配置。P2 的 [词卡/版式/强调、逐场及逐 cue 覆盖](captions.md)已在 [`captions/compile.mjs`](../cli/lib/captions/compile.mjs)及 [`Captions.tsx`](../template/src/engine/Captions.tsx)落地；[字幕导出](../cli/lib/captions/subtitles.mjs)不读展示分页。
- [x] **B0a｜独立声音产线。** [`bgm`](../cli/commands/bgm.mjs)与[`sfx`](../cli/commands/sfx.mjs)可分开准备；有 [曲库](../library/music/catalog.json)、可选 MusicGen、程序化音乐和[音效库](../library/SFX.md)（含已入库的生成音效与程序化变体）。[`compileSoundDirection`](../cli/lib/audio/direction.mjs)编排留白、音乐压低、叙事锚点，不能替代声音导演试听。[`audio/mix.mjs`](../cli/lib/audio/mix.mjs)、[`audio/mux.mjs`](../cli/lib/audio/mux.mjs)使用时间线及音轨清单，可生成外部 AAC 母带与 PCM 分轨；另保留 Remotion 原声路径。见[合成规范](../stages/compose.md)及 [混音](../tests/mix.test.mjs)、[封装](../tests/audio-mux.test.mjs)测试。
- [ ] **B1｜验证并收口新项目的 Fish relay 首选策略。** 目标是新主线生产配置优先经 relay 用 Fish S3 Pro、配置 `qwen3-tts-local` 整片兜底；先验证 relay 的模型 ID、真实费用类别、音色授权、缓存指纹与能力，设计可回退的新项目配置/adapter，不默改现有官方直连和 Mango 项目。归属 `voice/`（预算归 [`core/costs.mjs`](../cli/lib/core/costs.mjs)），不在 `build` 或字幕实现供应商切换。验收：模拟缺 key、不可达/限流、无效 WAV、缺参考声、部分重跑及缓存重用；可用回退记录实际 provider/model，`--only` 不切整片音色；免费模式不调用未知或付费 relay，缺可用路由即明确阻断；真实 provider 单次试听必须另获授权，不能把 fixture 当服务可用证明。测试入口：[Fish](../tests/fish.test.mjs)、[Qwen3](../tests/qwen3.test.mjs)、[旁白](../tests/narration.test.mjs)、[模式](../tests/orchestration.test.mjs)。
  - [x] **配置与夹具验收。** 新项目在 `onevideo.json` 的 `tts` 中显式设置 `provider: "fish-s3"`、`model: "relay"`，走 `https://api.mangoqwq.com/v1` 的语音接口并仅使用 `MANGO_API_KEY`；再填项目内参考 WAV 的 `ref` 路径与逐字稿 `refText`，即配置本地 Qwen3 整片兜底。`relay` 缺省请求 `s3-pro-free`，也可用 `relay/s3-pro` 明确请求付费档。实际路由记录为 `fish-s3-relay` 并与官方直连分开缓存；既有官方直连和 Mango 配置不需迁移。夹具覆盖 B1 的故障路径、整片回退与缓存；已缓存的整片可离线重用，重新尝试首选路由用 `onevideo tts --force`，不要带 `--only`。
  - [ ] **真实供应商验收。** 尚未获批发真实请求；relay 实际可用模型、费用、音色授权、听感及 Qwen3 实机推理均未验证。不能因模型名带 `-free` 就视为免费：免费模式拦截未知费用的 `s3-pro-free` 和按付费处理的 `s3-pro`，仍可用已有缓存或配置好的本地兜底。
- [ ] **B2｜校音和字幕实证（含 §8 的 P2-B）。** 用 A1 冻结音轨在 P0 `launch`／`dates` 对照中英混排、数字保护、术语强调、底板、非重叠与可懂度。核对 `captionCues` > 场景 > 项目，三档分别对 style/preset 生效；短语、秒数、倒数 cue 只切整行呈现，不挪标准时间。选择一段中文含数字、单位、年份、英文专名和停顿，以独立转写或人工时间标注核对；分别记录 WAV 测得停顿、估算词边界和真实偏差，覆盖 9:16 短行与无有效词时间的降级。不为换皮重合成。验收：同一字幕行的 SRT/VTT 逐字节相同，旁白请求和 WAV 不变，字幕/来源条/图表互不遮挡；按[字幕设计](captions.md#验收)及[读音规则](tts-pronunciation.md)填时间点和听读记录，无法量测注明原因。回归：[caption-pages](../tests/caption-pages.test.mjs)、[pronunciation](../tests/pronunciation.test.mjs)、[timeline](../tests/timeline.test.mjs)、[contrast](../tests/contrast.test.mjs)。
  - [x] **冻结输入与展示合同。** [B2 实帧与时序证据](phase-b2-b4-evidence.md#b2--冻结字幕)：两种画幅各自换皮、逐层继承、字幕字节与旁白不变；记录 WAV 停顿和独立 ASR 对照，不作听读或真实词首误差结论。
- [ ] **B3｜验证 BGM 选曲与降级。** 分别准备匹配 mood/节拍的免费授权曲、可复用的 AI 曲和程序合成预设；显式指定的曲目缺件或哈希错必须报错，不以同名或近似生成曲静默替代，非商业项目可按许可使用 NC 曲目。记录原曲及播放 WAV 哈希、出处、录音许可；AI 还要记录模型/权重许可、提示词、种子及实际输出，不把权重许可当成成品许可。验收：合法曲库、准备失败、手动选用合成兜底、竖版复用的可重复矩阵；节拍与已选切点对齐，没有吞字，缺一项不能假记存在。归属 [音乐准备](../cli/lib/audio/music.mjs)和[曲库](../cli/lib/library/music.mjs)；[MusicGen 测试](../tests/music-library.test.mjs)是单列依赖的可选实跑，不在每次测试下载模型。
  - [x] **离线选择与失败矩阵。** [B3 来源与哈希证据](phase-b2-b4-evidence.md#b3--bgm-路径)：免费授权曲、AI 缓存夹具、手动程序预设、缺件／哈希校验、NC 标记、竖版复用和节拍夹具；不含实际 MusicGen 推理或成片听感。
- [ ] **B4｜验证 SFX 选用与缺件路径。** 候选按库授权、动作、材质、情绪和时长试听；覆盖免费库、已生成素材、程序合成，记录 `plan/sfx-lock.json` 与听到的 ID/SHA-256。按 [音效库合同](../library/SFX.md)验证未锁类别可用候选、外置精确 ID/锁定文件缺失或哈希错拒绝；如需按项目提示生成新音效，先定义离线导入和审听合同，不把已有批量[策展脚本](../library/sfx-curation.mjs)当作生产中自动生成的 adapter，也不在运行时强装模型。验收：独立运行 BGM 不改音效锁，独立运行 SFX 不改配乐，替换声音不移动旁白、字幕和画面 cue。[音效测试](../tests/sfx.test.mjs)为入口。
  - [x] **音效锁与独立重跑。** [B4 选用与隔离证据](phase-b2-b4-evidence.md#b4--sfx-锁与分层)：免费库、入库生成和程序素材的 ID/哈希，拒绝外置缺件和错件，固定旁白/字幕/画面；不含按条件试听。
- [ ] **B5｜声音导演和混音人工验收。** 用同版同响度比较带/不带声音导演或不同选曲，核查钩子留白、揭示、章节、结尾收口和来源页，听人声自然度、齿音/爆音、情绪、断句、ducking、SFX 遮蔽、底噪与过渡；正常耳机和移动设备至少各做一次。核对同版分轨、母带和成片对位、48 kHz 采样钟、源/输出哈希与 QC 报告；区分 Remotion 原声与外部母带，不把 `mix --compare` 等同于成片或将音量比当可懂度。验收：审听者、切版、时间点、接受/拒绝及理由可追溯；按 [QC 默认阈值](qc-thresholds.md#成片-qc)核对响度、真峰和静音，不因通过技术 QC 将 `not_checked` 改成主观通过。测试：[sound-direction](../tests/sound-direction.test.mjs)、[loudness](../tests/loudness.test.mjs)、[audio-manifest](../tests/audio-manifest.test.mjs)。

**本阶段出门条件：** 冻结/新合成轨道分别标明；旁白、字幕、BGM、SFX、混音可各自重跑而不串层；机器报告、实际试听和未覆盖清单均在 E/F 引用同一切版。

## C · 混合视觉、主题、调色、镜头与转场

- [x] **C0｜现有视觉链。** [`assets/suggest.mjs`](../cli/lib/assets/suggest.mjs)先按场景搜候选；[`fetchAsset`](../cli/lib/assets/fetch.mjs)按资产声明执行 capture/generate/existing 路由（并非永远「图库优先」），已配置的图片/视频模型可按顺序回退，图生视频失败可按条件回退原静帧，或按已有 URL/检索词走库存。[素材规范](../stages/assets.md)和[授权规则](licensing.md)说明纪录片档案、生成内容与真实界面各自要求。P1 语义表面、P2 字幕、P3-A 确定性媒体滤镜、P3-B 证据配方与 P4-A 意图转场已有实现，详见 [主题](theme-style-design.md)、[调色](color-grading-design.md)、[转场](p4a-intent-transitions.md)及[配方](scene-catalog.md#纪录片证据配方定位--揭示--复核)。
- [x] **C1｜做一次四类素材的受控混剪验收。** 以 [mixed-source](../examples/mixed-source/README.md)（实拍、档案照、生成图）为起点，在验收副本补一段生成视频/静帧失败回退；镜头按事实所需在既有视频/照片、AI 图/视频间选择，图表可由代码输出。不让 AI 插画冒充史料；记录实际使用的 asset ID、片段入/出点、横竖裁切、来源、作者、许可和生成/回退决定。验收：预览能定位每个用到的镜头；真实/示意分明、画面支持旁白、成本阻断不发付费请求、缺关键证据不靠无关图库补位；模型错误、锁定、库存候选和回退适用性在 [generate](../tests/generate.test.mjs)、[suggest](../tests/suggest.test.mjs)、[schema](../tests/schema.test.mjs)补回归。动态 provider 验证另行获准，日常测试用本地冻结媒体与模拟响应。证据：[Phase C 验收包](phase-c-acceptance/README.md#c1四类素材受控混剪)（机器验收与静帧检查，未做人工连续观看）。
- [ ] **C2｜验证主题与轻量调色在混剪中的隔离（含 §8 人工观看）。** 相同 P0 或 C1 冻结时间线对比 `paper-documentary`/`print-archive` 和 grade 开/关。按 [`shared/grade.mjs`](../shared/grade.mjs)及 [`Media.tsx`](../template/src/components/Media.tsx)核查主题、素材、分镜的覆盖/禁用、媒体与 `FilmLook` 分层。验收：曝光/色温切换不刺眼；相同配色的图表/来源条/字幕/水印不被媒体滤镜染色；透明表面在真实帧过对比度门禁；未启用新字段仍保持像素和键兼容。[grade](../tests/grade.test.mjs)、[theme-contrast](../tests/theme-contrast.test.mjs)及实际固定帧是不同证据。 机器与静帧部分的证据见 [phase-c-acceptance](phase-c-acceptance/README.md#c2主题与轻量调色隔离)；§8 连续观看（切换是否刺眼）未做，故未勾。
- [ ] **C3｜P3-B 配方节奏与 P4-A 转场收口（§8）。** `documentary-verify-reveal` 已存在，长旁白先用 `bar-compare` 按 cue 揭示数字，再以 `documentary-verify` 短卡解释口径；不重做该配方。用长口播和短卡各取样，核查定位→揭示→复核、出处条、动静比与超过 4.5 秒的停滞；按 [动效规范](motion-rules.md)查看连续动作、转场重复和与事实无关的装饰。另选内部交界验证 `same-space`、`evidence-drill`、`chapter-break`、`time-jump` 用法，按 [`transitions.mjs`](../cli/lib/timeline/transitions.mjs)和 [`Visuals.tsx`](../template/src/engine/Visuals.tsx)核查同一进度、40% 上限、显式 enter/exit 优先，不移动 SFX 或旁白/字幕。验收：短卡不滞留、画面连续、图表比例真实；有意停留记录理由而不是提高门槛。测试：[library](../tests/library.test.mjs)、[motion](../tests/motion.test.mjs)、[timeline](../tests/timeline.test.mjs)、[gates](../tests/gates.test.mjs)。 机器与静帧部分的证据见 [phase-c-acceptance](phase-c-acceptance/README.md#c3证据配方节奏与编辑意图转场)；§8 连续观看（短卡是否滞留、转场与 swish 是否脱节）未做，故未勾。

**本阶段出门条件：** 横版至少完成固定帧对比和连续观看；选材、等级/回退、剪辑意图和 provenance 能定位到镜头；不引入 shader 或 LUT 隐式改旧项目。

## D · 9:16 构图与覆盖

- [x] **D0｜已有竖屏支持。** [`withAspect`](../cli/lib/timeline/aspect.mjs)、[`voice/variant.mjs`](../cli/lib/voice/variant.mjs)可派生独立时间线与字幕，冻结 P0 不重做 TTS。P4-B 的来源条 `lowerThirdBox`/[`fitOverlays`](../cli/lib/review/gates-layout.mjs)、窄屏 `bar-compare` 重排已实现。#115 又加入 [`shared/portrait.mjs`](../shared/portrait.mjs) 的轴刻度/留白/标注堆叠和 focus 投影，见 [共享几何测试](../tests/shared.test.mjs)；不把它们重复列为待实现。
- [x] **D1｜双线折线图标签重叠。** [`LineChartScene`](../template/src/scenes/Data.tsx) 的竖屏多线图用共享几何按稳定优先级放置端点与注释；空间不足时使用可折行图例及编号指引，不改原始点位或 cue。[验收证据](phase-d-acceptance/README.md#d1双线折线图)覆盖近值、交叉、密轴、长中英系列名和标注出现前/当时/保持，浏览器探针无重叠/出画，同输入 16:9 的五张固定帧逐字节不变。
- [x] **D2｜补 #115 和 tableau 竖屏回归空白（§8）。** 新增 `line-chart`/长标注、`focus` 同源异画幅及升高字幕，以及 tableau 主体 `reframe`、关键锚点、入/出画和故意失败样本。`gates-tableau` 仍只查 tableau；普通镜头/字幕交给 [布局门禁](../cli/lib/review/gates-layout.mjs)、共享 [safe-layout](../shared/safe-layout.mjs) 与 [探针](../tests/probe.test.mjs)。[验收证据](phase-d-acceptance/README.md#d2冻结-p0-与竖屏门禁)包括不降门槛的 P0 三帧/叠层 refit、横版及竖屏门禁。
- [ ] **D3｜双画幅交付试验。** 复用同素材、同冻结配音，在 [P0 横屏](../examples/p0-documentary/README.md)和 [P0 竖屏](../tests/fixtures/p0-portrait/README.md)检查 `footage/media/focus`、图表、纪录片证据配方与横竖标题/字幕/署名；移动端全屏试播、查长标签及手写定位优先级。验收：`validate` 无布局错误，`preview` 文字可读，SRT/VTT 对到各自切版；变体可复用音轨却不回写横版 storyboard、坐标和标准字幕。执行 `node template/render-regression.mjs --p0-portrait <冻结副本>` 或 `ONEVIDEO_P0_ROOT=<冻结副本> npm test`，记录 38 dB 及叠层位置检查。[自动与静帧证据](phase-d-acceptance/README.md#d3双画幅交付自动与静帧部分)已存档；手机全屏试播和人工完整观看未做，故未勾。

## E · 可复现渲染、机械 QC 和人审

- [x] **E0｜现有门禁。** [`productionProfile`/`buildPlan`](../cli/lib/core/production.mjs)及 [`build`](../cli/commands/render.mjs)已有独立模式、只读计划和 Remotion 锁；draft/preview 默认 free-only，release 有当前预览签核才渲染与跑成片 QC，任何 build 不代发。[QC 开发计划](qc-dev-plan.md#五实现说明)中的报告、预览补拍、探针、黑段/冻结证据与固定回归都有实现入口；[`state.mjs`](../cli/lib/core/state.mjs)绑定当前产物及审片主体，不是主观质量结论。
- [x] **E1｜用一份冻结工程重走模式与复用矩阵。** 先运行 `build --plan --json`，核对不动产物/不外呼；人工触发 draft 半分辨率/独立版本、preview 只出联系表、release 未签和过期均在预览停下，签核后才出主片并 QC。测试已有输入复用、缓存缺件、预算/worker 阻断、局部帧范围与版本 hash 对齐；没有合规路线明确报错，不拿占位替代。验收：模式不混为 `pipeline`、不会重写有效签核、`--allow-paid` 不绕过预算、运行时不自动切换、任何模式不自动发布。见 [制作模式](production-modes-design.md)、[制作编排](production-orchestration.md)、[orchestration](../tests/orchestration.test.mjs)、[state](../tests/state.test.mjs)、[worker](../tests/worker.test.mjs)。 见 [Phase E 证据](phase-e-evidence.md)。
- [x] **E2｜交付分开的机械证据。** `validate --need-timings` 查 schema、来源、数字、节奏和版面；`preview` 检查普通字 ≥4.5:1、大字 ≥3:1，以及采样预算/未测窗口；`qc` 查编码、尺寸/帧率、时长、LUFS、峰值、旁白掉句、黑段、冻结和静止率，绑定切版与音轨清单。保持 [现有阈值与 fail/warn 区分](qc-thresholds.md)：如 slideshow 风险均分 ≥4 阻断，技术 QC 剪辑采样不能覆盖全片，不抹掉故障或为了绿灯调参。验收：坏例能定位实际帧/时间轴帧、场景与问题；未测、warn、fail 各有结论，诊断不改 storyboard/音轨。回归：[gates](../tests/gates.test.mjs)、[probe](../tests/probe.test.mjs)、[qc](../tests/qc.test.mjs)、[renders](../tests/renders.test.mjs)。 见 [Phase E 证据](phase-e-evidence.md)。
- [ ] **E3｜补 P2-B/P3-A 等真实听看验收（§8）。** 用 A1 冻结输入，锁住实际 MP4、时间线、旁白与混音 hash；人工逐张看 QC 帧并分别完整播放横版与竖版，按 B2/B5/C2/C3/D 查音色/读音/停顿、可懂度、音乐是否压人、调色/剪辑、字幕安全区、事实证据与署名。用 `sheet`/`look` 只作辅助，意见回查实际帧，未覆盖不算 PASS。验收：记录审核者、版本、范围、时间点及证据路径，接受的 warn 要有理由；fail 或有争议由人决定修改方向，修后人手触发重验，不能启动闭环。签核前遵守 [review](../stages/review.md#人工检查必须做)；没做试听、没看完整片或未获审阅，不把技术 QC 写成人工通过。
- [x] **E4｜登记条件性测试覆盖。** 常规 `npm test` 与 `npm run typecheck` 均必跑；把 [回归浏览器/恢复 P0](../tests/render-regression.test.mjs)、[MusicGen](../tests/music-library.test.mjs)、模板依赖缺失时受影响的 [geo](../tests/geo.test.mjs)、[generate](../tests/generate.test.mjs)、[orchestration](../tests/orchestration.test.mjs)、[probe](../tests/probe.test.mjs) 和 [POSIX 文件名用例](../tests/qc.test.mjs) 分别记录前置条件和跳过原因。验收：每个发布候选列明实际运行/未运行/人审覆盖，常规测试绿不等同浏览器像素、真实生成或完整看片。浏览器禁网检查适用于回归夹具，不声称生产全进程网络隔离。参见 [QC 实现](qc-dev-plan.md#五实现说明)。 见 [Phase E 证据](phase-e-evidence.md)。

## F · 发布、归档和来源可追溯

- [x] **F0｜已有发布能力。** [`publish`](../cli/commands/render.mjs)验证当前通过 QC 且人工签核的主片字节；[发布包](../stages/publish.md)有标准字幕、章节、描述、署名、画幅产物/字幕和可选分轨；[`publish/web.mjs`](../cli/lib/publish/web.mjs)、[`web/`](../web)提供播放分档，[`archive/`](../cli/lib/archive)记录 MangoDrive 回读哈希。[handoff](../cli/lib/publish/handoff.mjs)保留接手上下文。第三方平台上传仍由人办理。
- [ ] **F1｜对双画幅建立明确的审阅和出包证据。** [`publish`](../cli/commands/render.mjs) 当前检查主片审批；`publishFormats` 对未要求重建的过期画幅仅告警，主片的审阅结论也不代表后来补渲染的竖版已人审。发布前按 E 审阅实际竖版和对应 SRT/VTT，记录其独立切版/哈希/QC；先人工阻断过期或未经核对的变体，再设计逐画幅绑定与签核如何进入 `state`/发布记录，保持旧数据兼容。验收：缺审批、输入变更、错切版字幕、篡改成片或拿未看过的变体都不能被流程当作发布通过；`--web-only` 只对已确认的同一成片补编码。[publish](../tests/publish.test.mjs)、[publish-web](../tests/publish-web.test.mjs)、[state](../tests/state.test.mjs)为验证入口。
  - [x] **逐画幅签核绑定与发布门禁实现。** 已新增 `qc --aspect`、`approve review --aspect` 及 `state.formats[aspect].review` 哈希锁定，[`publish`](../cli/commands/render.mjs) 拒绝未审/过期/篡改变体且不代为重渲染，详见 [Phase F 证据](phase-f-evidence.md#f1双画幅审阅与出包门禁)；真实 9:16 人工观看（E3/D3）未做，故主项未勾。
- [ ] **F2｜逐项核许可与 provenance。** 从实际播放资产而非候选表追到原始出处、日期、作者、协议、是否可商用/再分发；声音追到真人/音色许可与实际 provider、曲库/自带音乐、SFX、生成模型及各文件哈希；AI 画面与音乐按平台要求披露，不把权重许可写成成片授权。依 [授权规范](licensing.md)区分普通视觉资产白名单拒 NC/ND、仅在条款允许时用 NC 音乐/音效与私用基准，不能将「免费」等同可公开发布；嵌入内容也要核查。验收：同片号的来源页、简介、音轨清单、生成/回退记录与实际用料一致，未知权利标未知并停止相应分发。
  - [x] **冻结 P0 与规则审计。** 已按实际播放时间线与音轨清单逐项核对视觉、旁白、配乐、SFX 哈希、授权门禁负例与简介一致性，详见 [Phase F 证据](phase-f-evidence.md#f2逐项许可与-provenance-审计)；因 `mango` TTS 音色商用/公开发布授权为未知，阻断真实分发，故主项未勾。
- [x] **F3｜做演练式交付，不直接部署。** 用本地或获批隔离位置验证 SRT/VTT、章节、海报、简介、分轨、各画幅、网页分档、归档恢复和切版/哈希一致。按 [架构中的 Web 链路](architecture.md)、[合成归档说明](../stages/compose.md#归档到-mangodrivearchive--restore)核对授权音素材不随项目误发、历史版本可取回、web 只服务已发布目录；未批准不传 Drive、不启发布 timer、不实际投稿。验收：用 [archive](../tests/archive.test.mjs)、[handoff](../tests/handoff.test.mjs)、[web-sync](../tests/web-sync.test.mjs)、[web-worker](../tests/web-worker.test.mjs)夹具验证失败路径；接手清单列锁定项、未完成项、审核人与证据，mango 决定是否真正发布。 见 [Phase F 证据](phase-f-evidence.md#f3隔离交付归档恢复与交接演练)（仅本地隔离演练，未上传 Drive、未启 timer、未真实投稿）。

## G · 延期清单（原路线图 §7；另立设计、非主线阻塞）

- [x] **G1｜双语字幕轨。** [契约](captions.md#双语字幕轨g1)覆盖源行绑定、缺译/读速降级、横竖安全区及独立的硬字幕/可选轨开关；只扩展字幕域与呈现/发布接口，WAV 与主轨 SRT/VTT 不变。验收：[bilingual-captions.test.mjs](../tests/bilingual-captions.test.mjs)覆盖画幅绑定、主轨字节一致、降级、开关、来源和发布；`npm test`、`npm run typecheck` 通过。Remotion 实渲染 Postman `hook` 单轨/双轨同帧：16:9 帧 44、9:16 帧 30；对照、完整 PNG 和输入/输出哈希见 `~/g1-evidence/{16x9,9x16}-comparison.png` 与 `manifest.json`，译文保留机器来源，未标人工核对。
- [x] **G2｜外部 SRT/VTT 导入。** [导入合同](captions.md#外部-srtvtt-导入g2)定义重叠拒绝、场景绑定、旁白/剪辑时钟与偏移、非法输入、超界以及原文件哈希；只导入行时间，不产生词时间。[回归](../tests/caption-import.test.mjs)覆盖标准行往返、重叠与坏时间负例、横竖绑定、预览失效、G1 双语组合和无导入兼容。[架构测试](../tests/architecture.test.mjs)验证依赖边界；16:9、9:16 Remotion 静帧（0.70s / 1.50s / 2.70s）对照多行字幕、空窗及第二场字幕。
- [x] **G3｜ASS 导出。** [导出合同](captions.md#ass-字幕导出g3)定义发布开关、底板/强调/字体、静态降级、转义、厘秒取整和画幅映射；只从字幕域导出，不改硬字幕和 SRT/VTT。[ASS 回归](../tests/ass-captions.test.mjs)验证 FFmpeg → Matroska → ASS 事件往返、libass 帧、横竖版、双语和导入来源；[发布回归](../tests/publish.test.mjs)验证开关、SRT/VTT 字节一致和清理。FFmpeg 4.4.2/libass 实渲染并检查 16:9、9:16：0.50s 中英混排、强调、转义和换行，1.50s 上锚点档案条，2.50s 设备槽紧凑底板（`~/g3-ass-evidence/{16x9,9x16}-{documentary,archive,device}.png`）。
- [x] **G4｜实测词时间与生产 ASR（[字幕契约](captions.md#实测词时间g4)）。** 按最终 WAV 与行表绑定可选词级 ASR，明确实测、插值、未覆盖和导入行区间的来源；低可信度、错配或服务不可用时安全回退，无默认 ASR 依赖。验收：[固定夹具](../tests/word-timing.test.mjs)验证中英、日期、数值匹配与错配、横竖词卡区间合法、来源区分、低可信度/缺失回退、WAV 缓存绑定、换皮不重跑及关闭时与旧版兼容；[架构检查](../tests/architecture.test.mjs)验证音频/字幕依赖方向。夹具不访问真实 ASR 服务，不声称实录精度。
- [x] **G5｜解析和应用 `.cube` 3D LUT。** 接在 P3-A 媒体层合同之后，独立于 [`shared/grade.mjs`](../shared/grade.mjs) CSS/SVG 滤镜；[设计](color-grading-design.md)规定大小、域、插值、许可、确定性、坏文件及禁用处理。布局、字幕与声音域不感知 LUT。
  - 验收：[`cube.test.mjs`](../tests/cube.test.mjs) 覆盖恒等、色卡、域、坏文件及缺失；[`render-regression.test.mjs`](../tests/render-regression.test.mjs) 核对恒等/关闭 PNG 完全一致，暖色 LUT 的色卡 `[40,90,160] → [62,90,120]`，水印区域不变，视频解码与帧序列均调色，导出 MP4 与同一静帧的色卡样点差在 3 个 RGB 码值内。关闭 LUT 的 Postman 三张回归 PNG 与基线提交 `8119230` 同环境产物逐字节一致。
  - 实拍对照：[NASA Apollo 11 AS11-40-5875](https://images.nasa.gov/details/as11-40-5875)，Remotion 第 30 帧（960×540），自制暖色 LUT 关闭/开启，产物 `g5-stills/g5-apollo11-off.png`、`g5-stills/g5-apollo11-on.png`；色卡对照/视频同目录 `g5-off.png`、`g5-on.png`、`g5-video.mp4`。
- [x] **G6｜色彩空间管理与 WebGL/GLSL。** 先用 [调色设计](color-grading-design.md)所述媒体层和 A2 固定环境，分析何时确需输入/输出色彩空间约定（如 ACES/Rec.2020）、超出 CSS/SVG 的 shader；色彩空间合同先定，G5/G6 的执行后端依赖它的适用范围，不预设必须上 GPU。验收：已知输入到输出可重复、确定性及无 GPU/不支持时的回退明确，绝不作用于整帧 UI/字幕；测得性能和平台差异后才考虑启用。不将自动 AI 调色/自迭代加入本路线。
  - 合同：[调色设计 · G6](color-grading-design.md#g6色彩空间合同与-webglglsl-执行后端)。工作/输出空间为 sRGB（BT.709 原色、D65、SDR、8-bit）；素材可选 `colorSpace`（`display-p3`/`rec2020` 做原色转换，`srgb`/`rec709` 不处理），HDR PQ/HLG、对数与 ACES 由 schema 拒绝；输入空间先于 G5 LUT，只作用于显式素材，深度图/遮罩与整帧 UI/字幕不变。
  - 后端：CPU（[`shared/colorspace.mjs`](../shared/colorspace.mjs)）为默认参考；`render.colorBackend: "webgl"` 显式选用 WebGL2/GLSL，无 WebGL2、编译失败、纹理超限、上下文丢失或 GL 报错时明确回退 CPU 并记日志。
  - 验收：[G6 证据](phase-g6-evidence.md)——已知向量、CPU/WebGL/无 WebGL2 三路一致且可重复、水印不变、旧项目 Postman PNG 与 `origin/main` 逐字节一致；1080p 实测 WebGL2（SwiftShader）比 CPU 快约 41%，未测真实 GPU，故默认保持 CPU。
- [ ] **G7｜授权清关与盲评样本补齐。** [基准 v1](../benchmarks/README.md) 的 12 个片段当前为 0 清关，没有匹配的完结事实类 held-out 或 9:16 成片。先校验原版 SHA-256，查清旁白、嵌入视觉、SFX 和 BGM 权利及可分发条件；公开可看不等于清关，未获授权只记 `not_covered`。达到同题材条件的横/竖持出样本单独版本化，不重排或调参污染 v1 split。随后按 `benchmark inventory/sheets/aggregate/merge` 做两位审阅者分离的匿名比较，七维各打分并标具体时间点；保留分歧、独立硬门禁与缺测，不算总分替代发片审批。测试覆盖坏例 detector，不假称已完成实际盲评。可与 A–F 并行办许可，只有获准的媒体才进入盲评分发。

## 结项规则

每张任务卡交付：输入和成片版本/哈希、负责的领域与回归用例、命令及报告位置、实际人审范围、已接受告警和缺测理由。开发 PR 至少跑 `npm test`、`npm run typecheck` 和对口现有测试；画面 PR 追加固定帧，音频 PR 追加同版听评，出片 PR 按 E/F 逐门签核。仅当相应证据已存档才把 TODO 勾掉。常规文档或代码检查不触发成片迭代，也不构成发布许可。
