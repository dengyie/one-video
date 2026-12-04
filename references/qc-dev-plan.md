# OneVideo 质检开发计划

**基线与目标。** 方案基于 [PR #72](https://github.com/dengyie/one-video/pull/72) 已合入的 `main`（调研时为 `54cc8f9`）。目标不是提高一个综合「好看分」，而是让每次质检都能回答：检查了哪个版本、覆盖了哪些镜头、哪里失败、为什么、打开哪张图能复核。

**范围。** 只做机械质检、取样与证据、回归测试。字幕生成和样式、主题与画面设计、出片模式、素材获取、配音、混音母带、SFX/BGM 审查均不在此计划内；可以读现有字幕区间和字幕／水印探针来核验画面，不从声音推断对齐，不改这些模块的产物。人工仍负责审批；不自动调用 `onevideo look`、改素材、重渲染或开始成片质量迭代。

## 一、现状与缺口

| 层次 | 当前入口与行为 | 还缺什么 |
|---|---|---|
| 分镜门 | [`checkProject`](../cli/lib/review/check.mjs) 在 schema 校验后运行布局、节奏、事实等门禁。[`slideshowRisk`](../cli/lib/review/gates-slideshow.mjs) 以五维 0–5 分识别 PPT 化，均分 ≥4.0 阻断；原有静态场景比例门仍独立。 | 分数只有阻断时汇总输出，无逐维场景证据；自动镜头、声明有运动与确实出现有效画面事件不是一回事。 |
| 预览门 | [`preview`](../cli/commands/render.mjs) 默认采样场景 30%、80%，另采样贴纸活跃点；[`probe.mjs`](../cli/lib/review/probe.mjs) 测量遮挡／出框。[`ContrastProbe`](../template/src/engine/ContrastProbe.tsx) 记录 DOM 文字，合成同帧无字背景；[`contrast.mjs`](../cli/lib/review/contrast.mjs) 取局部背景的第 10 百分位，普通字 4.5:1、大字 3:1。写 `out/qc/contrast.json`；一处实测失败即无可审批预览。 | 固定时间点能错过短字幕、短揭示；零样本没区分「没有预期文字」与「探针没采到」；部分命中缺少裁图、采样理由和覆盖说明。 |
| 成片门 | [`runQc`](../cli/lib/vision/qc.mjs) 校验视频流、尺寸、帧率和时长；在约 2 fps 的 64×36 灰度帧上检测黑屏和冻结。黑屏优先用实测字幕／水印范围豁免这些像素；冻结与一秒前的画面比，另算静止占比。主片写 `plan/review.json`，其他版本写 `out/qc/<版本>/review.json`。[`state.mjs`](../cli/lib/core/state.mjs) 用成片与时间轴身份检查审批是否失效。 | 标记区间集中在可读字符串；审查图固定在场景 60%，不一定命中异常。冻结的现有差分仍使用整帧；字幕变化可能掩盖静止画面。低频采样和简单首尾排除不足以区分有意转场、暗部有效画面、意外黑帧。 |
| 可选审片 | [`director.mjs:look`](../cli/commands/director.mjs) 用联系表做人工显式发起的模型审片，已有事件核对、机械门禁印证和亮度核对。 | 模型得分与机械门禁职责不同。本期不把模型意见并入阻断，不新增审片循环。 |
| 引擎回归 | [`render-lint.mjs`](../template/render-lint.mjs) 以 AST 检查已知 URL、网络 API、`Date.now()` 和 `Math.random()`；[`render-regression.mjs`](../template/render-regression.mjs) 对 Postman 两张 PNG 比较 RGB PSNR ≥38 dB。 | 静态检查无法看到动态生成的 URL 或第三方调用。Postman 比较目前默认不运行；基线缺少环境元数据、结构化差异证据和窄画幅覆盖。[CI](../.github/workflows/ci.yml) 已有中文字体的示例渲染作业，但没有显式比较这两个基线。 |

本地 `npm test` 会跑门禁、预览探针、对比度、成片检测、架构测试及静态 lint／PSNR 算法单测；浏览器基线比较需显式开启。CI 在 Node 20/22 跑测试和类型检查，另用 Postman 静音夹具渲染示例。当前已有 [`gates-pacing.mjs`](../cli/lib/review/gates-pacing.mjs) 用 `screenEvents` 检查画面长时间没有变化，并为部分节奏问题建议移动 cue；缺的是把分镜判断与实际编译事件按场景对照输出，而非新造一套节奏门。

## 二、上游源码对照

下列为本次直接阅读的 GitHub 源码快照，不是功能宣传；不引入上游运行时或复制实现。

| 来源、核对的实现 | 借鉴与不照搬 |
|---|---|
| **OpenMontage** `ba0f204eabf9`：[`lib/slideshow_risk.py`](https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9/lib/slideshow_risk.py) 为每维保存分数与理由，区分修订和阻断；[`lib/verify_scene_pacing.py`](https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9/lib/verify_scene_pacing.py) 对每条 cue 匹配最近视觉地标，并报告偏差及区间溢出；[`lib/source_media_review.py`](https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9/lib/source_media_review.py) 将技术探测和抽帧证据分开；[`skills/meta/reviewer.md`](https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9/skills/meta/reviewer.md) 要求阻断项有具体修正建议。 | 保留 OneVideo 的五维权重与 4.0 门槛；补齐维度理由、责任场景和时间轴证据。用现有事件检验 cue，不把 `shot_intent`、`hero_moment` 等上游字段变为新必填项，也不把「有静止镜头」等同失败。 |
| **HyperFrames** `6f130ed9cbcc`：[`commands/lint.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/cli/src/commands/lint.ts) 与 [`utils/checkPipeline.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/cli/src/utils/checkPipeline.ts) 分离静态与浏览器实检，后者区分采样网格、按元素聚合持续问题并挑证据；[`commands/contrast-sample.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/cli/src/commands/contrast-sample.ts) 在去字背景的文本框内取样；[`utils/blankSpan.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/cli/src/utils/blankSpan.ts) 验证空段两侧硬切且段内确实为空。 | 用有上限的事件采样、覆盖标记和异常裁图；黑段需复核两侧与转场，不能照搬浏览器「空舞台」作为 MP4 黑帧定义。OneVideo 已有稳态对比度阻断，不直接照搬单采样降级规则。 |
| **HyperFrames 回归**：[`producer/src/regression-harness.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/producer/src/regression-harness.ts)、[`regression-harness-psnr.test.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/producer/src/regression-harness-psnr.test.ts) 以帧索引配对，检查样本数量和逐点阈值；[`producer/src/noNetwork.test.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/producer/src/noNetwork.test.ts) 实际验证单测进程禁网，[`engine/src/services/renderNetwork.browser.test.ts`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/engine/src/services/renderNetwork.browser.test.ts) 才是浏览器网络策略集成测试。 | 将静态警戒线和动态断言分开，记录失败帧，不把单测禁网误当成网页渲染已断网。使用 OneVideo 自己的本地素材与浏览器夹具。 |
| **Remotion** `ea1f5edfd1ed`：[`renderer/src/render-still.ts`](https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed/packages/renderer/src/render-still.ts) 在设置视口、定位帧后截图；[`test/validate-selected-frames.test.ts`](https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed/packages/renderer/src/test/validate-selected-frames.test.ts) 验证空列表、重复、越界。**Motion Canvas** `7b91435c301d` 的 [`flow/scheduling.ts`](https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d/packages/core/src/flow/scheduling.ts) 用具名事件驱动 `waitUntil`；**Revideo** `b5de67a009a5` 的 [`renderer/server/validate-settings.ts`](https://github.com/midrender/revideo/blob/b5de67a009a5/packages/renderer/server/validate-settings.ts) 在渲染入口归一化／校验参数。 | 采样先量化到有效且唯一的帧索引，再读取 DOM；复用 OneVideo 编译出的 `screenEvents`/cue，不引入新运行时、帧时钟或渲染入口。 |
| **VideoLingo** `d2d5a046d975`：[`core/_5_split_sub.py`](https://github.com/Huanshere/VideoLingo/blob/d2d5a046d975/core/_5_split_sub.py) 验证分句数与宽度，[`core/_6_gen_sub.py`](https://github.com/Huanshere/VideoLingo/blob/d2d5a046d975/core/_6_gen_sub.py) 把词时间戳映射到句区间，并有未命中回退。 | 质检将「时间轴预期有字幕」和「画面检测到文字」分别记录，不把未匹配当通过；不引入 ASR、不重做断句／字幕对齐，也不以时序覆盖判断语音同步。 |
| **MoneyPrinterTurbo** `5c6f14f370ec` 的 [`test_zoom_alpha_alignment.py`](https://github.com/harry0703/MoneyPrinterTurbo/blob/5c6f14f370ec/test/services/test_zoom_alpha_alignment.py) 用少量像素断言透明掩模与缩放画面一致；**Editly** `dc46674052ea` 的 [`configuration.test.ts`](https://github.com/mifi/editly/blob/dc46674052ea/test/configuration.test.ts) 校验边界，[集成测试](https://github.com/mifi/editly/blob/dc46674052ea/test/integration.test.ts) 探测成片时长。**ShortGPT** `3df4e0f7a422` 的 [`core_editing_engine.py`](https://github.com/RayVentura/ShortGPT/blob/3df4e0f7a422/shortGPT/editing_framework/core_editing_engine.py) 在图片载入错误时打印并跳过。 | 给掩模和局部小缺陷写像素级夹具，给成片容器写探测级断言；缺失内容必须成为可定位的覆盖不足或故障，而不是安静跳过。不采用 Editly 测试的远程素材依赖，也不复制 ShortGPT 的执行器。 |

补充两处直接影响设计的差异：OpenMontage 的 [`review.schema.json`](https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9/schemas/artifacts/review.schema.json) 规定等级与处理状态，具体修正建议则来自 reviewer 流程，而非该 schema 的必填字段；OneVideo 只借鉴发现项结构，不采用其自动复审轮次。HyperFrames 的 [`layout-audit.browser.js`](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbcc/packages/cli/src/commands/layout-audit.browser.js) 区分溢出的几何框与经过祖先裁剪后实际可见的区域；本期先用新增时间点扩展现有布局探针覆盖，不重写布局算法。HyperFrames 对只出现一次的对比度失败可能降级；OneVideo 当前没有这条规则，方案只对明确缺稳态的点另记覆盖，不把稳定画面里的失败降为告警。

## 三、设计与接口

### 1. 可追溯的门禁证据

- 在 `cli/lib/review/` 保持规则与汇总，拟新增纯模块 `evidence.mjs`，将现有 `issue` / `check` 映射为带 `schemaVersion: 1` 的可选证据字段；不移除或重命名现有 `issues`、`checks`、`verdict`。一条记录包括 `id`、`status`（`pass|warn|fail|not_checked`）、`scene`、`fromFrame`、`toFrameExclusive`、`fileFrame`（成片部分渲染时）、`measurement`、`threshold`、`evidence`（项目相对文件路径及可选归一化框）与 `hint`。无时间位置的跨场景门禁用 `scenes`，不伪造帧号。
- 时间以原时间轴帧编号为准，区间左闭右开；局部渲染的帧路径、抓图和文件内时间，统一通过版本记录提供的起始帧转换。一个区间跨多个场景时保留原区间并列出命中的场景。报告保留当前 `subject` 审批机制和时间轴哈希，补画幅、采样设置、覆盖计数；对无法核对的历史版本标注限制，不让其报告流入主片审批。
- `validate` 仍走 `checkProject`，可为现有风险维度输出理由、贡献场景 ID 和替代做法（建议新增 `validate --json`，JSON 标准输出，退出码沿用现有规则）。先不改 PPT 风险判定：比较已编译 `screenEvents`、弱镜头标记、实际使用的 cue；与分镜判断不一致时只给解释，不增加自动阈值。计划测试含纯文本、假运动、装饰性视觉、继承同一场景和连续设备画面。
- 预览继续写 `out/qc/contrast.json`；成片继续写原 `review.json` 并在对应 `qc/` 目录写 `findings/`，只给失败／警告截证据。命令行摘要展示规则、场景、时间、阈值与报告链接。正常 `warn` 可复核、`fail` 保持原阻断；`not_checked` 要列出理由，不能计为通过。诊断尽量给预期动作，但不让 QC 自动编辑任何上游文件。

### 2. 预览：事件采样＋对比度覆盖

- 拟新增 `review/preview-samples.mjs`，输入只读 timeline，输出按帧去重的 `{frame, scene, reasons}`。保留 30%／80% 和贴纸采样；新增已编译字幕稳定窗口／具名视觉事件后的候选。按「先补没覆盖的场景，再补没覆盖的事件类别」选帧；默认**每场最多补 4 张**（不计已有样本及用户显式指定点），逐类记录已测／预算未选／没有稳定窗口。错开实际入场、转场和字幕淡入淡出；若短事件不存在可见稳态，不造一个稳态样本。
- `ContrastProbe` 只返回可读文字区域与必要样式，沿用去字 PNG，按归一化文本框取真正背景。保留第 10 百分位与 **4.5:1 / 3:1**（24 CSS px 或 18.67 CSS px 且字重 ≥700），不混入抗锯齿像素。稳定区域一处实测低于阈值仍阻断；纳入抽样但不稳定、文字在素材中不可测、覆盖因预算不足则单列原因。预计有字幕却整段没有探针数据时给覆盖告警；渲染器未返回探针包、帧号不一致等操作失败不能产出可审批预览。明确这是抽样，不声明 WCAG 整体通过。
- 浏览器只暴露探针契约，不读取字幕／画面组件源码或改其逻辑；对比度与决策留在 `review`，图像解码由命令层调用 `vision` 适配器。报告需能打开原静帧并定位最差区域。

### 3. 成片：黑段／冻结复核与证据

- 第一遍沿用 **约 2 fps、64×36、亮度 <10、黑段 >0.6s、冻结差 <0.6（滞后 1s）且 >8s、静止样本 >45%**；尺寸／帧率／时长规则不变。仅对候选黑段及相邻采样边界逐帧复核，避免稀疏抽样把刚超过阈值的黑段判为通过；报告记录复核帧率。预期淡入淡出／转场要同时有时间轴证据和画面证据，不能仅按「邻近剪切点」自动放行。有实测叠加层位置的成片仍由意外黑段阻断；没有实测数据时仅告警，保留报告和证据，不因此阻断发布。首遍抽样仍可能漏掉短突发异常。
- 冻结差分另算排除两帧字幕／水印框**并集**的画面差，避免移动字幕被视为主体运动；逐对报告有效像素比例，覆盖不足或旧版无框时保留整帧算法并注明。只保留现有冻结警告级别，不新设创作风格门槛。失败区间最多出起点附近、中点和终点附近三张证据图；现有每场一张审查图保留。只改 `vision/qc` 的视频测量与 QC 命令适配，不移动或改动同文件现有音频检测。

### 4. 可重跑的画面回归

- 质检回归先跑 `lintRenderTree`；不通过就不启动比较渲染。浏览器实测在加载页面之前安装只允许本地 bundle 和素材服务的请求策略，运行时拼接的非允许来源请求应被阻止并报告，夹具不发真实外网请求；正例验证本地素材确实能正常渲染。仅在 QC 回归使用适配器／测试隔离，不扩展产品渲染路由；浏览器和依赖安装是准备步骤，不算渲染期访问。不要宣称覆盖浏览器之外整个进程的网络行为。
- Postman 保留两个现有关键帧，再加一个独立的窄画幅文字／遮挡夹具。基线清单记录场景、帧索引、fps、画幅、分辨率、缩放、渲染器／浏览器／字体版本；固定本地素材、字体和帧索引，不依赖真实时钟或未设种子的随机数。比较同尺寸同帧的 RGB，沿用每张 **≥38 dB**，不直接复制上游阈值。追加局部区域断言，防止小范围字幕或图标错误被全图 PSNR 平均掉。失败保留基线、实际、差分图与最差帧；以现有 `node template/render-regression.mjs --write` 为显式刷新入口，先在相同环境生成候选、人工查差图，再提交 PNG 与清单，CI 不刷新基线。
- 基础测试不要求浏览器。先在现有 CI 示例渲染环境手动验证重现性（含浏览器及 Noto CJK 字体版本），再提议显式运行 `ONEVIDEO_RENDER_REGRESSION=1 node --test tests/render-regression.test.mjs`；专门回归作业中，缺依赖／缺基线是准备失败，不得显示绿色跳过。CI 接线另列为末期改动，不改任何出片模式或渲染器实现。

### 依赖边界

`cli/lib/review` 读分镜／时间轴、输出门禁与证据；`cli/lib/vision` 读画面像素、输出测量；`cli/commands` 负责文件 I/O 与组合两者；`template` 仅提供浏览器中可观测的探针与测试运行器。继续由 [`tests/architecture.test.mjs`](../tests/architecture.test.mjs) 约束，`Video.tsx` 保持薄合成层，`review` 不直接引 `vision`，渲染／字幕／音频层也不引 QC 规则。新增的 report 数据不回写 storyboard、timeline、素材清单或音轨；没有审片反馈自动回路。

## 四、分期、验收与测试

| 阶段 | 交付与验收 | 现有套件里的测试入口 |
|---|---|---|
| 0 · 方案 | 本文独立 PR；先评审，后开发，不改行为。 | 校验 Markdown 链接、`git diff --check`。 |
| 1 · 证据契约 | 先补风险的逐维解释和报告兼容层；同一输入可重现同一组证据。比较主片、历史版本、局部版本；报告不会互相覆盖或放宽审批。旧 JSON 消费者无须升级。 | `node --test tests/gates.test.mjs tests/state.test.mjs tests/renders.test.mjs tests/architecture.test.mjs`。覆盖 4.0 边界、过期审批、非零起始帧和跨场景事件。 |
| 2 · 预览覆盖 | 夹具在默认两帧之间插入短稳定字幕及轻微亮背景，新增采样能发现；静态高对比、短淡出不报错；必需探针缺失不会留下可审批的预览，报告能定位坏帧。单个样本预算耗尽不会伪报全部覆盖。 | `node --test tests/probe.test.mjs tests/contrast.test.mjs tests/state.test.mjs`；在现有浏览器夹具覆盖透明底板、横竖画幅、中文文字以及「没有字幕」与「字幕未测」的区别。 |
| 3 · 成片复核 | 有意片头片尾淡黑和暗场不误报；无意黑段在有叠加层探针时仍 fail，无探针时仅 warn；底图冻结而字幕更新仍 warn，轻微持续运动不过度判冻。局部版本报告明确文件帧与时间轴帧，报告链接可打开。 | `node --test tests/qc.test.mjs tests/renders.test.mjs`；用本地合成视频验证 2s 黑段、暗而有细节、淡变、移动字幕覆盖、真实慢运动与旧版无探针。 |
| 4 · 回归工程 | 同环境连续两次对照可重现；替换半透明遮挡或一张故障帧时精确报出案例及帧号。动态请求实测不出网，局部画面改动能触发像素断言；确认 CI 偶发差异后才接入门禁。 | `node --test tests/render-regression.test.mjs` 加显式浏览器运行；各实现 PR 最后跑 `npm test` 与 `npm run typecheck`。 |

阶段 1 不依赖浏览器或其他模块 PR，可先交付；2、3 共用证据契约，但分别测试、分别审阅；4 不作为发布门禁的前置依赖。开发以合成负例和固定示例验收，不对完整成片做自主质量迭代。未运行上游项目或验证其 CI，也未在本方案阶段重新测 OneVideo 当前阈值；新增取样预算和复核频率必须用夹具验证后才能落地。

## 五、实现说明

- `onevideo validate --json` 输出兼容的 `issues/errors/warnings`，另带逐维分镜诊断与编译事件；`--strict` 语义不变。质检不会回写分镜、字幕或音轨。
- `onevideo preview` 保留默认联系表与审批方式；补拍帧和失败裁图在 `out/preview/`，采样预算／稳定窗口／字幕探针结果在 `out/qc/contrast.json`。预算未选和缺稳定窗口记录为未测，不阻断。未改原有预览命令准备输入的步骤；新增 QC 规则只读。
- `onevideo qc` 保留原先的审查图和报告位置；视频黑段、冻结的证据写入对应 QC 目录的 `findings/`。成片先按原网格找内部候选，再细采样；转场豁免只适用于由编译时间轴标识、并由相邻画面支持的黑段。旧版本没有匹配时间轴时，新证据只报告文件帧。蒙版只在两帧都有实测、且保留至少一半画面时参与冻结差分，否则回退整帧。成片探测、音频检查和人工审批的所有权不变。
- 有浏览器的回归命令：`ONEVIDEO_RENDER_REGRESSION=1 node --test tests/render-regression.test.mjs`。设 `ONEVIDEO_REGRESSION_ARTIFACTS` 可保留 JSON、实拍帧及失败差图。禁网测试仅对回归夹具的浏览器 HTTP(S) 请求生效：环回地址用于本地素材和 bundle，其他地址由不转发的本地代理拒绝，不代表生产渲染已部署全进程网络隔离。
- CI 在现有 `render-example` 作业中运行该回归，固定 Ubuntu 22.04 以匹配已验证的基线比较环境，失败上传证据；常规 `npm test` 不启动浏览器。原 Postman PNG 保留，旧环境未完全记录；新竖幅基线在清单中记录环境。可用 `node template/render-regression.mjs --write --artifacts <目录>` 显式重建，人工检查差异后再提交。
