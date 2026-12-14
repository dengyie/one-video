# 视频管线 · 媒体、分镜与画幅

## 新项目默认视觉

不带 `--example` 的 `onevideo init` 默认使用 `playful-collage`；`--style` 仍可选择旧主题。已有工程、样例和未声明 style 的旧工程保持原行为。新主题采用逐场变化的亮色图案；普通图片场景用大主图、独立横竖构图和错速移动的贴纸层。自动拼贴只使用本镜头的图片（配角为装饰图形），不会把无关证据图混入本镜。实拍、显式编排的字幕与来源叠层仍由作者控制。素材记录和授权门控不变：仅省略自有、个人用途素材的自动角标，其他素材仍照常显示。

新主题默认启用声音规划层的自动动作音效，每个自动选中的音效最多使用四次；没有变体可用时留白。不改作者指定的音效、字幕、旁白或音乐。音频和视觉仍只通过已编译时间线交接。

## 现状与目标

[`assets/suggest.mjs`](../../cli/lib/assets/suggest.mjs) 推荐候选，[`fetch.mjs`](../../cli/lib/assets/fetch.mjs) 准备授权素材和生成素材；[`assets/media.mjs`](../../cli/lib/assets/media.mjs) 管媒体文件和帧序列，[`assets/compile.mjs`](../../cli/lib/assets/compile.mjs) 解析媒体引用到时间线。[`timeline/compile.mjs`](../../cli/lib/timeline/compile.mjs) 以旁白测时为轴；`shots.mjs` 解析镜头轨、硬切和 `ramp` 节点，`props.mjs` 与 `tableau.mjs` 处理继承及几何，`aspect.mjs` 派生画幅。[`Visuals.tsx`](../../template/src/engine/Visuals.tsx) 唯一挂载 [代码场景](../scene-catalog.md)，`Media.tsx` 处理视频解码或帧序列以及变速取样。混源和竖屏基础已在 C1、D1/D2 落地；全片 D3、U6b 尚未结项。

目标是让实拍、档案、生成示意和代码图表各司其职，镜头随证据和旁白推进；同一声音时钟在 16:9 与 9:16 下维持相同的叙事切点，输出可重复、可核对的实际构图。竖版从主体与数据标签出发，不依赖横版裁切。

## 模块边界

- CLI 命令负责 IO/编排；素材继续在 `assets/`，生成继续在 `generate/`（返回素材数据，向 assets 只可引 `media.mjs`）。视觉测量由 `vision → core`，门禁归 `review → timeline/captions/voice/library/core`；不把分析器或审核规则塞进 scenes。
- `timeline → assets/vision/library/audio/captions/core`，在时间线层收口，不能引 `voice`、`review`、模板或上游实现。画幅测时复用在命令边界接 `voice/variant.mjs`。CLI 和模板只共用 `shared/camera.mjs`、`shared/tableau.mjs` 等纯几何/时序，不共享 React 或文件读取。
- 模板 `Visuals → scenes → components/engine`；媒体取样归 `Media.tsx`。视频拥有边界在哪里、镜头如何取景；[特效](effects.md)拥有边界如何视觉过渡，[滤镜](grading.md)拥有像素如何调色；它们不能伸入字幕/音轨。

## Schema 与兼容合同

| 作者输入 | v1 时间线输出 / 默认 |
|---|---|
| `plan/assets.json` 的素材 ID、`file/kind/license/source`；分镜媒体 props、`backdrop.asset` | `assets[id].src/kind/credit` 及可选 `seq/frames/fps/depth/depthStep/depthFrames/luma`；按现有处理使用解码视频或已有序列；用到的缺件按现有门禁报告，不臆造素材、不抹出处。深度序列不是可见媒体图像。 |
| `storyboard.json` 的 `camera`、`shots`、`cues`，如 footage 的 `props.startFrom/ramp[{at,speed}]` | `scenes[].from/durationInFrames` 为全片起帧与长度，`shots[].{t,zoom,x,y,rotate,cut,ease}` 用场内秒、归一坐标；场内 `cues` 也是秒。`startFrom` 为源媒体秒偏移；变速改变视频取样，现有静帧回退可转成镜头运动，两者均不拉长本场、不重定时旁白。 |
| 目标画幅及既有场景覆盖，如 `media.props.portraitFit` 与 tableau 重构图 | `aspect/width/height` 及各画幅独立 `scenes`；覆写只作用于对应切版，不回写横屏和原始分镜。 |

本轮开发计划先扩夹具和现有字段覆盖，不新增持久字段、不迁移 schema、不改 `version: 1`。若已有字段无法表达新镜头，先提独立合同变更：只加明确启用的可选项，缺省不序列化，写清新能力的最小消费者，不借 `props` 暗改单位或全局默认值。旧手写/已编译时间线可直接播放；同版本渲染环境下未启用能力的固定输入保持镜头轨、切点、声轨和像素结果，不用更新基准遮盖偏移。

## 分阶段 TODO

- [x] **V0 · 基线。** 冻结 P0、Postman、C1 四类素材混剪的源文件、许可、WAV 和切点；补最小定帧编号短视频，记录原生解码／JPEG 序列 fps、非零起点、最后有效帧、有／无深度。固定每镜头一张中帧及所有硬切左右帧。
- [x] **V1 · 媒体取样与排程。** 打表对照 `timeline/shots.mjs` → `Media.tsx` 的 ramp 起止、剪片偏移、短素材尾部、硬切前后与 draft/正式帧号。先用编号帧证明差异，再定位是源取样、项目帧换算或门禁；共享确有重复的纯数学，不能把浏览器解码搬进 shared。未配置 ramp 的旧路径保持一致。见[编号帧基准](../../tests/fixtures/video-v0/numbered-clip-baseline.json)：15 fps 源素材用 24/30 fps 项目时钟实测，含两种解码路径与半尺寸 draft 切点邻帧。
- [ ] **V2 · 证据镜头与横版节奏。** 以导演意图核对每个关键事实的场景和 cue；验证实拍/档案/生成明确标记、图表单位和来源清楚；逐镜替换装饰性静止画面，检查继承世界的连续性与剪辑节奏。固定现有转场选择用于本阶段，转场表现留给特效。
  - [x] 机械：在独立的 [P0](../../examples/p0-documentary/storyboard.v2.json) 和 [C1](../../examples/mixed-source/storyboard.v2.json) 分镜中绑定关键事实与口播 cue，核对图表单位、来源和口径、生成视频及静帧回退的标记；保留 v1、原切点与转场、字幕和声音计划。见[镜头核对表](#v2-镜头核对)及[回归测试](../../tests/video-evidence.test.mjs)。
  - [ ] 以冻结的 P0、C1 实际素材与测时重跑横屏预览；mango 连续观看，复核证据有效时长、档案/示意辨识、遮挡、继承世界连续性与横版剪辑节奏。
- [ ] **V3 · 竖版覆盖。** 用同声轨验证 media focus/contain、tableau/map 与多线图长标签，极端边缘主体和升高字幕；检查首尾、切点、证据揭示帧和 overlay 安全区。保留横版快照，对覆盖缺失报诊断而不是悄悄裁掉事实。
  - [x] **机械（合成对照）：** 在同一测时下用 `onevideo stills --aspect 9:16 --key-frames` 抽取首尾、硬切相邻帧和证据揭示后的稳定帧；验证缺失的边缘主体和地图点有诊断、遮挡焦点证据的 overlay 和字幕有告警。架构、schema 和布局测试通过；未更新横版快照。
  - [ ] 用冻结的 P0/C1 素材与同一声轨复验；保持 Postman ≥38 dB 门禁。
  - [ ] 由 mango 在手机上逐镜检查并签核。
- [ ] **V4 · 双幅移交。** 交付实际 timeline、镜头/来源清单与采样帧，保留版本与哈希，作为滤镜/特效两管线唯一对照底片。D3/U6b 真片验收不以静帧替代。
  - [x] 机械（合成对照）：两幅从同一旁白测时编译，实渲 PNG；核对镜头中帧、场景首尾、硬切邻帧、来源与 SHA-256；相同环境复跑产物一致。见[双幅移交测试](../../tests/video-handoff.test.mjs)。
  - [ ] 用冻结的 P0/C1 素材和旁白生成移交包，由 mango 复核双幅样帧。
  - [ ] mango 连续观看双幅真片，结合独立 QC 完成 D3/U6b 验收。

## 验收门

- **机械：** `node --test tests/{architecture,schema,timeline,scenes,motion,tableau,gates,renders}.test.mjs`；验证旧快照、相邻帧、非法素材与竖屏不漏字。项目上用 `onevideo validate --need-timings`、`onevideo stills --scene <id> --at 0,0.5,1 [--aspect 9:16]`、`onevideo preview`，人签 preview 后用 `onevideo render`（竖版加 `--aspect 9:16`），分别 `onevideo qc` / `onevideo qc --aspect 9:16`。保持既有静止/黑段/对比度门禁，Postman 实渲 [≥38 dB](../qc-thresholds.md)；未改帧在同环境做逐像素对照，P0 竖版另按 A1 实跑。
- **人工：** mango 逐镜看横、竖中帧、切点前后和最终实片：主体不出画，档案与示意可区分，证据有效时长足够，节奏不PPT化，标题/出处/字幕不互遮；竖屏在手机全屏复核。接受的告警和未覆盖帧要有时间戳，QC 不能代签。

**非目标：** 新素材平台/生成模型、自动导演修片、调色新品、声音/字幕重做、重新实现 Remotion/FFmpeg 或自动发布。

## V4 移交包

在准备好实际素材、声轨和 `plan/timings.json` 的工程内运行 `onevideo video-handoff`。命令走双幅 pre-compose 门禁，在同一旁白文件和场景帧时钟上分别编译，不重新配音、不覆盖项目的 timeline 或 timings。使用当前工程的素材（含已有的帧序列）和编译设置；先按原流程准备所需输入。

以 `out/video-handoff/v1-<manifest SHA-256>/manifest.json` 为[滤镜](grading.md#分阶段-todo)和[特效](effects.md#分阶段-todo)的唯一对照底片入口。比较实验固定同一 manifest 哈希，不各自从当前分镜重编底片。manifest 记录交接版本、Remotion 版本、旁白文件哈希，以及每幅实际送渲的 v1 timeline、镜头/来源清单和全尺寸 PNG 的相对路径、版本与 SHA-256；源媒体仍在原工程 `public/` 中，不随包复制。相同输入与渲染环境的相同字节落在同一个目录。

镜头区间用全片帧号 `[from, end)`，每镜取中帧；另取场景首尾、硬切前后（含 `match-cut` 实际换图）和揭示/文字等稳定采样帧。重合帧只存一份并保留原因；`coverage` 保留未找到稳定样帧的项目。manifest 的 `acceptance.stillsReplaceFullFilm` 恒为 `false`，D3/U6b 仍须全片人工验收，不写入任何审批。

镜头/来源清单对使用 JPEG 帧序列的视频同时记录原文件哈希和 `frameSequence`（目录、帧数、聚合 SHA-256）。聚合值对每帧的小写十六进制 SHA-256 按帧号从 1 顺序拼接后再计算 SHA-256，包括未抽样的帧。

## V2 镜头核对

P0 的导演意图是用档案与同一任务日历解释往返过程，不把日期差说成航时。画面替换只在 V2 副本里做：片头用 E-8 实拍接同机位发射镜头；档案照先给完整靴印和编号，再随口播推近；章节卡改为不预告数值的任务顺序图，接同一零点的两条数据。Postman 是继承世界的对照：`hook` 建立小镇，`walk → snow → lights → dawn` 继承同一个 tableau；没有把故事里的环境画面当成事实证据，也没有改这些场景或 V0 基准。

| P0 关键事实 | 场景 / 口播 cue | 画面与来源 |
|---|---|---|
| `launch-date` | `launch` · “1969年7月16日” | NASA E-8 档案实拍与发射日期来源条 |
| `bootprint-photo` | `bootprint` · “任务档案照片” | NASA 照片 AS11-40-5877；“靴底的纹路”时推近，不声称是第一步 |
| `landing-offset` | `dates` · “日期相差4天” | NASA Apollo 11 任务记录；7 月 20 日相对 7 月 16 日为 4 天 |
| `return-offset` | `dates` · “日期相差8天” | 同源、同零点、同单位，7 月 24 日为 8 天；在“不是精确飞行时长”揭示口径提示 |

C1 以实拍的火焰、档案照的鞋纹、想象中的地平线串起三个尺度。`launch` 的 E-8 档案实拍在“托着阿波罗十一号升空”对应升空证据，`bootprint` 的 NASA 档案照在“一枚靴印”对应照片证据。最后一镜在“抬向远方”打开画幅，明确标为“AI 生成示意 · 非历史影像”；生成视频与静帧回退都不是月面无风的证据，口播事实的出处仍在研究清单。

复跑时在项目副本把 `storyboard.v2.json` 复制到 `plan/storyboard.json`，不改原项目，也不重新合成旁白。P0 按[冻结素材说明](../../examples/p0-documentary/README.md)准备配音、测时和媒体；C1 使用[已有成功或回退素材清单](../phase-c-acceptance/README.md#c1四类素材受控混剪)及对应实物（两份清单都以 `horizon-drift` 引用生成素材），把归档清单的 `<relay>` 占位网址换回[原公开网址](../../examples/mixed-source/plan/assets.json)及对应 `clip`。运行 `onevideo validate --need-timings`、`onevideo stills --scene <id> --at 0,0.5,1` 和 `onevideo preview`。P0 未取到冻结附件时，公开来源重新下载的档案媒体与按固定切点缩放的静音测时只用于诊断静帧和门禁，不代替冻结版或听审。
