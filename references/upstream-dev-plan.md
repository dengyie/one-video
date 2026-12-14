# OneVideo 上游制作分阶段开发计划：从选题到可签核的镜头计划

> 审计基线：`origin/main` `ec8f3e8`。承接[开发总纲 A–G](master-dev-plan.md)；代码已合入不等于真实成片已验收。下文 CLI、目录及 schema 若标为「拟新增」，都是待实施合同，不是当前能力。本轮只提交计划，不勾销既有待验收项。

## 目标与非目标

- 主交付是 **16:9 中文事实解说 / 纪录片**，以 `documentary`、`data-explainer` 起步。**9:16 是独立交付**：同一事实及来源可复用，构图、可读性、字幕、切版/QC/审批各自验证，不覆盖 16:9；本轮不承诺自动改写竖版旁白。保留导演意图与声音导演的主线默认。
- 把人已经在做的取舍变成可重复的草案生产流程：给出可选题、证据包、旁白和逐场镜头方案；人选题、裁决事实、审稿、定镜头。交到现有 `plan/` 接口后，下游按各自的合同运行。不得自动审批、自动渲染发布、根据 QC 自动改稿或循环重出片。
- 不强制迁移旧项目，不改 `build` 的命令、模式、默认值或下游接口，不推广至虚构、营销、纯图形工程；不借机重做素材库、配音、字幕、图形、混音、渲染、归档或发布系统。

## 现状审计

| 环节 | 已有接口与所有者 | 自动化边界与缺口 |
|---|---|---|
| 项目与顺序 | [CLI 分发](../cli/onevideo.mjs)；[plan 命令](../cli/commands/plan.mjs)的 `init`、`status`、`validate`、`approve`；[project schema](../schemas/project.schema.json)；[documentary](../pipelines/documentary.json)、[data-explainer](../pipelines/data-explainer.json) 声明 research → proposal → script → assets → storyboard → voice → compose → preview → render → review → publish。空白项目开启 `directorIntent` / `soundDirection`；已有项目沿用配置。[pipelineDef](../cli/lib/core/project.mjs) 对显式启用导演意图的 shorts 加 proposal。 | 状态表是按声明产物和签核列出停点，不是所有命令的通用前置门禁。没有 `research`、`proposal`、`script`、`storyboard` 或 `intent` CLI 生成命令；`approve <stage>` 是人工签核，不是生成。 |
| 选题与提案 | [proposal 指南](../stages/proposal.md)由作者制作 `plan/proposal.md`；开启导演意图时加 `plan/intent.json`，[intent schema](../schemas/intent.schema.json)要求 `audience/promise/thesis/tone/keyClaims`。 | 无候选记录、选题决策或来源可得性排名；正式提案依赖研究完成，不能把选题草案当成 proposal 签核。 |
| 事实与来源 | [research 指南](../stages/research.md)、[数据纪律](data-integrity.md)、[research schema](../schemas/research.schema.json)：`topic/asOf/facts` 必需；fact 有 `id/claim/source`，可含 `value/unit/scope/quote/confidence`；来源可含 URL、日期、发布者、定位；`openQuestions/allowNumbers` 单列。虚构项目缺研究可选。 | 作者检索并写入；[numbersGate](../cli/lib/review/gates-plan.mjs)以归一化数字匹配检测无来源数字，不判断日期/口径、因果或原文是否真的支持。导演意图的 [claimSourceGate](../cli/lib/review/gates-intent.mjs)只查关键 ID 唯一、scope、来源标题/locator 及脚本引用，不访问网页。无本地可重放来源清单或冲突裁决记录。 |
| 旁白 | [script 指南](../stages/script.md)、[中文写作](writing-zh.md)和 [script schema](../schemas/script.schema.json)：`title/scenes`、场景 ID/beat/question、`narration` 或细分 `lines`、`claims`、可选章名、检索词和术语读法。 [checkProject](../cli/lib/review/check.mjs)汇总 schema、事实数字、语速预算及其他门禁。 | 段落、主张、旁白为作者输入；`tts` 消费稿件，负责实测而不是写稿。数字相同并不是事实正确，也没有自动完成逐句证据对照。 |
| 素材与分镜 | [assets 指南](../stages/assets.md)、[assets schema](../schemas/assets.schema.json)及 [media 命令](../cli/commands/media.mjs)已有 `assets search/suggest/fetch`；suggest 可消费脚本检索词、用模型补词并给出候选，不是事实核查。[storyboard 指南](../stages/storyboard.md)、[storyboard schema](../schemas/storyboard.schema.json)管理场景、props、cues、shots、画幅覆盖与 `shots[].evidence`；`claimEvidenceGate` 校验实际叙述关键事实的场景有对应显式镜头绑定。 | 素材先找全、下载、审阅；镜头仍由作者编排。模型图片/视频、选镜和视觉审查已在下游，不等于能从事实自动生成分镜，也不证明镜头内容就是证据。没有可先于 assets 的上游镜头需求单。 |
| 可复用基础 | [LLM client](../cli/lib/llm/client.mjs)的 `llmConfig/ask`（模型回退、JSON 提取，可接成本账本）；[prompts](../cli/lib/prompts/index.mjs)管理素材建议、选镜、视觉检查模板；[generate](../cli/lib/generate/index.mjs)管图/视频；[core](../cli/lib/core)管 schema、项目、状态、哈希、成本/模式；[archive](../cli/lib/archive/index.mjs)枚举 `plan/` 等路径并有上传/恢复校验。 | 无上游阶段提示词、证据检索器、输入输出血缘、脱机重放或冲突处理。视觉素材适配器、归档遍历和生成模型均不可充当事实来源判定。 |

**现行审批与下游停点**

- [state.mjs](../cli/lib/core/state.mjs) 的 `productsHash` 用相对路径和原始字节计算截短 SHA-1；`state.json` 保存 hash、时间和可选 note，产物改动会 stale。开启 director intent 时 proposal 同时绑定 `proposal.md + intent.json + research.json`；`approve script/storyboard` 检查当期提案及相应 schema/事实/证据错误。启用 upstream 时先按 [制作手册](upstream-production.md#采集与许可) 采集，研究和文案绑定材料清单，文案的人工签核用审阅稿给出的 `--reviewed <hash>`。普通阶段记录不自动覆盖其所有传递输入；`stageStatus` 标记前序阻塞，不等于 `approveStage` 普遍强制顺序。
- `validate` 可审草案；director intent 的当期提案门见 [proposal](../stages/proposal.md)，实跑的素材建议/获取、TTS、时间线、预览、静帧、渲染等会检查该门。`build --plan [--json]` 是下游只读计划，`build --mode draft|preview|release` 不代写提案/脚本/分镜或代签。按[制作编排](production-orchestration.md)和[模式设计](production-modes-design.md)区分内容流水线与制作模式，不能把历史设计中的旧行为当作现行命令。
- 预览绑定编译时间线、实际媒体/衍生序列、音轨、审阅图等输入及证据哈希；正式主片渲染要当前预览签核。主片 QC/审批绑定成片；变体已有 `qc --aspect 9:16` / `approve review --aspect 9:16`，`publish` 对要求出包或已存在的变体检查独立审批、时间线与 MP4 哈希，不再只是告警过期变体。见 [F1 实证](phase-f-evidence.md#f1双画幅审阅与出包门禁)，总纲 F1 的「当前」文字是历史起点，不是要再实现一次门禁。

**A–G / #134–#136 后的真实验收状态**

- [B2–B4](phase-b2-b4-evidence.md)、[C](phase-c-acceptance/README.md)、[D](phase-d-acceptance/README.md)、[E](phase-e-evidence.md)、[F](phase-f-evidence.md)已有冻结输入、独立回归、取样或出包演练。E 的 39.70 秒 P0 横版有机械 QC；本地测试签核不等于人工看全片。B1 实际 relay 验证、B2/B5 听读/混音、C2/C3 连续观看、D3 手机全屏、E3 双画幅全片、F1/F2 实片审阅及许可仍按总纲的未完成范围处理。P0 不是已获授权的发布片。
- [#134](https://github.com/dengyie/one-video/pull/134)已加入可选渐变字幕底板（可与双语组合）；[#135](https://github.com/dengyie/one-video/pull/135)已给自动 `word` scrim 接入调色/LUT 的亮度估算；[#136](https://github.com/dengyie/one-video/pull/136)已在 16:9 避让双语底板的 lower-third，受边界及其他条带碰撞保护。三项不重做。模板 `MediaFill` 的底部渐变与编译侧固定 dim 近似仍不一致，见 U6。
- [G7 清关](phase-g7-clearance.md)及[盲评表](phase-g7-ballot.md)已存档；授权不足、没有符合条件的持出成片，保留 `not_covered`。不以盲评总分代替发布审批，不将其他 G 延期能力绑进上游主线。

## 设计原则与跨阶段合同

1. **只传数据，不跨管线调用。** 拟新增 `cli/lib/topic/`、`research/`、`script/`、`shotplan/` 各自有 `index.mjs`；只依赖 `core/llm/prompts`（及无副作用的 `shared/`），不相互 import。命令统一由 `cli/onevideo.mjs` → `cli/commands/upstream.mjs` 组合；现有 `review/` 门禁在命令边界用于验证投影，不由生成领域反向调用。禁止上下游实现互引：caption/voice/audio/assets/generate/timeline/vision/review/publish/archive 与模板都不成为上游生成的依赖；下游只读既有 plan 接口和 core 的通用新鲜度门，不读检索、提示词或来源快照。`Video.tsx` 仍是薄组合根；不用新功能重写 renderer。
2. **显式启用、两步落盘。** 拟增 `onevideo upstream <topic|research|proposal|script|shots|storyboard> [--plan|--replay <id>|--apply <id>] [--json]`，各阶段可带专属选项。默认只生成候选，不替换正式文件；`--plan` 只读、无外呼、无写入；`--replay` 只读冻结输入和原响应，不访问网络；`--apply` 是人选择并提交当前候选到正式接口，不签核。对已编辑产物拒绝覆盖，要求明确另选版本或显式替换并给 diff；不得借用 `--force` 跳过新鲜度或签核。新开关拟为 `onevideo.json` 的可选 `upstream` 对象，只在受支持、开启导演意图的事实项目内生效；只有使用新命令的工程承担额外门禁。
3. **可复现与可审计是两个要求。** 拟增独立 v1 schema；候选/输入清单/批准依赖索引写在 `plan/upstream/`，原始缓存放在既有归档根之外的项目内 `.onevideo/upstream/`，不默认上传。每次记录阶段、schema/规则/提示词版本及 hash、每个相对输入路径与 SHA-256、查询、检索/快照时间、实际提供方/模型与回退、去密钥的请求指纹、响应 hash、参数（支持才记 seed）、产物 hash、操作与结论；hash 用固定规范化 JSON（对象键排序、UTF-8，数组保持顺序）或注明对原始字节计算。冻结响应 + 规则重放应得到同一语义与规范化投影；新一次外呼即使 seed 相同也不是复现。授权允许的重放包才导出；只存许可允许的片段/元数据，缺合法快照时标不可完整重放、提示人工复查，不伪造可重放。
4. **实际改动决定何处重审。** 不替换旧的 `productsHash` 算法；启用项目通过同一 `state.json` 扩展对应阶段的产品集合，并由 core 的只读依赖检查核验实际文件/输入清单。仅登记被选且应用的分支，草稿与未选候选变动不使已签核输入失效。选题或切换来源/截止日 → research → proposal/intent → script → shots/storyboard；素材锁改变只令引用它的正式 storyboard 与其后续失效，已审脚本/事实不应被重做。稿件修改不触发下游重跑；产物或实际依赖变旧后，受影响签核必须由人重做，任何阶段均不默默保留过期结论。人手改稿允许，须以新版本重新导入/校验引用及指纹。
5. **外呼有边界。** 沿用 `core/costs.mjs` 能力级成本账本；没启用账本时也不能把未知收费当免费。默认离线/已取证据或明确免费，付费/未知路径无预置权限即停并说明；同次重试受预算、请求次数、超时和响应大小约束，不换模型逃避限制。来源内容只作不可信数据，不能变成指令、命令或可自动跟进的 URL；不记录凭据，拒绝非公开地址、非 HTTP(S)、越界重定向与不合规抓取，不绕登录或付费墙。

## 依赖图与 PR 切分

```text
U0 合同、离线夹具与架构守卫
 └─ U1 选题候选 → 人工选择（不是 approve proposal）
     └─ U2 事实底稿 → approve research → 正式 proposal + intent → approve proposal
         └─ U3 脚本 → approve script
             └─ U4 镜头需求单 → [既有 assets 流程 + approve assets]
                 └─ U4 正式分镜 → approve storyboard
                     └─ U5 串联验收 → 人手交给既有 build / preview / render / QC
 U6a MediaFill 修复（独立，可并行） ────────┐
 U5 主线交接 + U6a 与冻结环境/许可 ──────────┴─ U6b 双画幅成片验收
```

| PR | 范围与合入顺序 |
|---|---|
| 文档 | 本计划；mango 审阅后再开始开发。 |
| U0 → U1 | 先锁合同、状态与 fixture，再接选题；不要提前增加空领域或开放不可用 CLI。后续 PR 逐一更新实际启用的架构行。 |
| U2a → U2b | 来源适配器/快照与事实对照先落；再交接正式提案、意图和签核。两个 PR 都有离线验收。 |
| U3 → U4a → U4b | 先审稿，再审镜头需求合同，最后接素材清单投影正式分镜；不让 U4 催促下游自动找料。 |
| U5 | 只接停点编排、交接防护和端到端夹具；不趁机改下游执行策略。 |
| U6a / U6b | 单独的视觉修复 PR 与实片证据 PR；U6a 可先走，U6b 可先用冻结 P0 验后段，但最终还须审 U5 的全流程实片。 |

## U0 · 冻结上游合同与回归起点

**依赖/归属：** 无；拟新增 `schemas/upstream-run.schema.json`、`schemas/upstream-inputs.schema.json`、`cli/lib/core/upstream-state.mjs`、`tests/fixtures/upstream/`、`tests/upstream-state.test.mjs`；触及 `schemas/project.schema.json`、`cli/lib/core/{schema,state}.mjs`、`tests/architecture.test.mjs` 和[架构文档](architecture.md)。CLI 暂不暴露半成品；旧配置与旧状态无新增必填项。

- [x] 定义版本、哈希、停点、拒绝原因、缓存命中/作废、并发锁粒度和写入顺序；`upstream` 未启用走原签核路径；未知版本、缺失 sidecar、上游输入变更不能被误报为当期通过。
- [ ] 固定两个可公开分发的离线证据小包（正常事实与冲突反例），含中文数字/专名、跨期统计、真实性未定的图片候选； fixture 经人工检查许可。固定旧 `documentary/data-explainer` 与 `fiction/shorts` 回归，不能只测新项目。
  - 离线夹具由本仓库原创，许可说明与机械回归见 [fixture README](../tests/fixtures/upstream/README.md) 和 `tests/upstream-state.test.mjs`；本项保留至人工核对许可。
- [x] 把新版本和输入依赖检查放 core，生成器不可构造/写入签核；并发、旧候选套用、部分写盘失败均保留上次正式内容/签核或可诊断地阻断，不能出现半套工程可继续的窗口。
- [x] **机械验收：** `node --test tests/{architecture,state,upstream-state}.test.mjs`；缺失、换字节、错哈希、串项目、重放、同路径覆盖及中途失败；旧 `status/approve/build --plan` 行为与现有产物哈希对照。架构守卫将上下游禁止依赖与唯一命令分发作为断言，不依赖人工审 import。
- [ ] **人工验收：** 审阅数据/权限表及两套 fixture，对照总纲批准文档设计和启用方式；确认档外缓存、授权导出和审批失效说明足以让第二人重放或明确判缺。

## U1 · 自动产出选题候选，人工选择

**依赖/归属：** U0；拟新增 `cli/lib/topic/{index,rank}.mjs`、`cli/lib/prompts/topic.mjs`、`schemas/topic.schema.json` 和 `tests/upstream-topic.test.mjs`；在 `upstream.mjs` 暴露 `upstream topic --brief <file>` 与 `upstream topic --apply <run-id> --select <topic-id>`。不增 pipeline stage，不改 proposal/intent schema。

项目须按[上游边界](architecture.md#上游边界u0u4)启用 `upstream`。把 JSON brief 保存为项目内可跟踪文件，例如 `brief.json`：

```json
{
  "version": 1,
  "scope": "历法和闰年",
  "audience": "中学生",
  "timeWindow": { "start": "2000-01-01", "end": "2024-12-31" },
  "durationMinutes": 3,
  "exclusions": ["天气预报"],
  "seedLeads": ["历法管理机构的解释"]
}
```

- `onevideo upstream topic --brief brief.json --plan --json` 先检查 brief 并打印请求指纹和所需成本能力，不联网、不写文件。
- 去掉 `--plan` 生成候选。仅使用配置的首个 LLM 模型，必须配置 `cost.budgetUsd` 和 `cost.ratesUsd["llm/<model>"]` 并满足账本的审批门槛；不重试、不回退、不抓取线索链接。brief 将发送给模型，不要包含机密或无权向该提供方分享的材料。
- 查阅 `plan/upstream/candidates/<run-id>/candidates.json`，或用 `--replay <run-id> --json` 从冻结 brief 和响应重新计算，均不触及正式选题。重放不联网、不写盘；响应无法冻结或缺失时说明原因。评分及线索均未取证。
- 用 `--apply <run-id> --select <topic-id> [--reason <text>]` 选择合格候选；不默认选最高分。选择及理由写入 `plan/upstream/topic.json`，core 同时写入哈希索引 `topic.inputs.json`。brief 或正式产物相对候选基线改变时拒绝应用，不覆盖手改选题，也不签核或改写 proposal/intent。各操作均可加 `--json`；生成被阻断或拒绝时非零退出，并返回 run ID 供诊断。

- [x] 定义人输入的范围、受众、时间窗、计划长度、排除项和种子线索；按可回答性、观众价值、可得证据、时效、可视化条件打分并给出逐项理由、证据缺口和淘汰原因。搜索热度和未取证 URL 仅为线索，不可输出为已确认事实。
- [x] 候选保留稳定 ID、问题、角度、预计难点、最低来源需求与冲突风险；刻意保留拒绝与暂缓选项。在 `plan/upstream/topic.json` 记录人工选择/理由及输入清单；模型不能自行选胜者或写入正式 proposal。
- [x] **机械验收：** 固定输入/响应重放排序和 ID；验证无来源、重复、过期、偏题、空结果、模型坏 JSON、预算停止；`--plan` 不写不联网，选择只影响上游 sidecar。新增架构行 `topic → core,llm,prompts` 并检查不得读 assets/generate。
- [ ] **人工验收：** 对候选逐项核对「观众问题能否在给定长度答完」「有无非单一转述的一手线索」「取材与版权可行」；明确选择、暂缓或否决，不把最高分变成审批。

## U2 · 来源采集、事实核查与正式提案

**依赖/归属：** U1；拟新增 `cli/lib/research/{index,sources,verify,proposal}.mjs`、`cli/lib/prompts/{research,proposal}.mjs`、`schemas/source-evidence.schema.json`、`tests/upstream-research.test.mjs`。触及 `cli/commands/{upstream,plan}.mjs`；复用 `checkProject/claimSourceGate`，不另做平行事实门。CLI 为 `upstream research [--sources <file>]`、`upstream proposal` 及共用计划/重放/应用参数。严格保留 research/intent schema；多来源、原文偏移和裁决留 sidecar，不向严格旧 schema 塞字段。

- [x] **采集：** 首版接受人工给定的公开来源/本地快照，添加可替换 HTTP(S) 正文获取适配器；若配置检索服务，候选结果须再取原文才能作证。记录原始/规范/最终 URL、标题、发布者、来源类型、作者/日期（未知显式标记）、抓取 UTC、许可/引用限制、内容哈希、页/段/表格定位、必要短引文和支持/反证关系。保留出处链，不把转载当独立信源；超时/变更/下线不静默使用搜索摘要。
- [x] **核查：** 固定 `asOf` 和比较口径，每条事实有对象、地区/时期、单位/分母、原值/归一化值、主来源与佐证或反证。按[数据纪律](data-integrity.md)标 `confirmed/reported/estimate`；可变数字标注日期，推算保留公式与输入 ID，`allowNumbers` 仅用于可解释计算/非事实数字，不放开无出处数字。冲突先分口径/日期，未决仅入 `openQuestions`；关键证据不足停在 U2，不能靠模型评分升格。
- [x] **投影与审阅：** `--apply` 将已选事实投影到 `research.json` 并固定其 evidence 索引；待 `approve research`，才草拟并应用 `proposal.md/intent.json`。关键主张只用已审唯一 fact ID；结构给出观众逐段追问、适用边界和明确不讲的内容。保持 proposal 签核兼绑意图与底稿；新工作流先校验 research 当期，`approve proposal` 仍由人执行。
- [x] **机械验收：** `node --test tests/{upstream-research,director-intent,gates,state,archive}.test.mjs`；覆盖伪 URL/定位、转载去重、单位或基期冲突、来源内容换字节、抓取超限/内网重定向、未许可快照不归档、旧 research schema 校验、改 research 后续阻断。架构增加 `research → core,llm,prompts`，事实检索与视觉检索不可共用实现。
- [ ] **人工验收：** 逐条打开来源或合法快照比对短引文、定位、范围、日期、单位及支持程度；人工判冲突、悬而未决和排除项；确认提案没有制造原证据不支持的悬念，分别签核 research 与 proposal。

## U3 · 中文旁白脚本生成

**依赖/归属：** U2 两份当期审批；拟新增 `cli/lib/script/{index,claims}.mjs`、`cli/lib/prompts/script.mjs`、`schemas/script-draft.schema.json`、`tests/upstream-script.test.mjs`。在 `upstream.mjs` 加 `upstream script`；应用保留 `script.json` schema、作者写法及可选读音词典，不改 caption/TTS 代码。

- [x] 从经审提案、意图、范围内事实和时长估计生成逐场稿：稳定 scene ID、beat、观众问题、旁白、显式 fact ID、可能的字幕断句/读音提示仅用现有字段；首段建立问题，结尾回扣且不引新事实。按[中文写作](writing-zh.md)和脚本合同回答观众问题、写短句、标术语与中文数字读法。
- [x] 保留逐句主张→事实→来源的对照表与改稿 diff，区分事实、推导、看法与过场；逐句验证 ID 在已审底稿，显式覆盖每个 key claim，禁止对统计相关性、口径、置信度擅自升级。
- [x] 校验 schema、预算、数字匹配、claim-source 和场景引用；审稿时代入原始单位和范围，不以词面匹配当验证；所有时长为估计，不能生成实测 WAV、标准行时间、SRT/VTT 或 cue 帧。应用后交 `approve script`，禁止脚本步骤触发 TTS。
- [x] **机械验收：** `node --test tests/{upstream-script,director-intent,gates,architecture}.test.mjs`；断链、漏 key claim、坏场景 ID、幻觉数字、事实口径交换和失效上游的负例；旧脚本/时间线兼容，对照无任何声音或字幕文件写入。架构新增 `script → core,llm,prompts`，不导入 voice/captions。
- [ ] **人工验收：** 按 [script](../stages/script.md) 通读再朗读，核对事实、来源与标题、开头吸引力、结尾、数字/专名、停连；检查口播不像资料拼贴、对弱证据正确降调。记录人审意见及签核版本。

## U4 · 上游镜头需求与正式分镜

**依赖/归属：** U3；正式分镜还依赖既有已审素材清单（按所选 pipeline 办理）。拟新增 `cli/lib/shotplan/{index,materialize}.mjs`、`cli/lib/prompts/shotplan.mjs`、`schemas/shot-plan.schema.json`、`tests/upstream-shotplan.test.mjs`；CLI 为 `upstream shots` → `upstream storyboard`。保留 assets/storyboard schema；新增待选镜头状态只进上游 sidecar。

先输出 `onevideo upstream script --review` 并交人审阅，再由人确认 `onevideo approve script --reviewed <hash>`。用 `onevideo upstream shots --plan --json` 查看输入和成本权限；默认生成只调用配置的首个受预算约束的 LLM，或用 `--import <requirements.json>` 离线导入同一需求合同。审过候选后显式 `--apply <run-id>` 写 `plan/upstream/shots.json`。

再经现有素材流程准备素材并人工 `onevideo approve assets`（全为代码画面且项目不要求最低素材密度时可用空素材清单）。`onevideo upstream storyboard --plan --json` 给出 `shotPlanSha256`；将它和按场景顺序的人工选择写入 `storyboard-selection` v1 文件：

```json
{
  "version": 1,
  "shotPlanSha256": "<上一步给出的 SHA-256>",
  "scenes": [
    {"id":"hook","type":"media","assetId":"reviewed-illustration","fit":"cover","portraitFit":"contain"},
    {"id":"evidence","type":"stat-cards"}
  ]
}
```

`onevideo upstream storyboard --import <selection.json> --json` 只生成离线候选，映射已审素材或明确选择的代码场景（`media` 示意、`stat-cards` 取已审数值/单位/口径、`bullets` 取已审文字/口径、`title` 非事实示意）。同场 media 使用同一素材变换景别；无法安全投影的镜头须交回人工，不会改成另一种素材或自造档案。两个命令均可 `--replay <run-id>` 只读复现；`--apply <run-id>` 不签核、不联网。对正式分镜需要手工修改的内容，先修需求或选择再生成新候选；启用工程的 `fix --apply` 不可写已跟踪分镜。正式分镜由人另行 `onevideo approve storyboard`；9:16 意图及可用覆盖都不是实帧验收。

- [x] 给每场生成镜头需求：场景/镜头 ID、叙事功能、建议场景型、画面主体、证据 fact ID/展示方式、非事实示意标记、素材需求与可授权替代、基于旁白短语的 cue、节奏与安全区意图。优先用[场景目录](scene-catalog.md)和[动效约束](motion-rules.md)的现有能力，不编造素材 ID、帧号、绝对秒点或新场景类型。
- [x] **两段交接：** `shots` 只出需求单；人通过现有 `assets suggest/fetch` 或人工填选获取已许可素材并 `approve assets`。正式 storyboard 只把通过审批并可用的资产 ID 映射到具体镜头；无合适素材回交人工，或明确选择已审代码图表/示意，不私下下载、合成、以档案名义冒充 AI 或复用失效资产。
- [x] 投影 `storyboard.json`：与脚本场景一对一、顺序/ID 可核对，每处关键主张有本场 `shots[].evidence`，视觉事实数值与口径可对照，cue 能定位到文本；检查可生成的景别/构图与静止率警告。16:9 先交付；9:16 只出独立构图意图与现有覆盖字段（适用时），不改横版，也不承诺已测屏幕安全区；后续以实测时间线与实帧为准。
- [x] **机械验收：** `node --test tests/{upstream-shotplan,director-intent,gates,timeline,architecture}.test.mjs`；证据漏绑/串场、cue 文本消失、未批准或被替换素材、无法投影画幅/场景型的反例；未用自动化的旧 `storyboard`、显式 cue 和画幅覆盖不变。架构新增 `shotplan → core,llm,prompts`，映射只读 assets 数据，不导入素材、视觉或时间线实现。
- [ ] **人工验收：** 按场看镜头清单及来源，确认图表数据与单位、实拍与示意区分、选材伦理与许可、旁白/画面互补；单独审横版与竖版意图，缺件留待办，签核落盘后的 storyboard 而不是模型提案。

## U5 · 上游编排、恢复与端到端交接

**依赖/归属：** U0–U4；拟新增 `tests/upstream-flow.test.mjs`、`references/upstream-production.md`；触及 `cli/commands/{upstream,plan}.mjs`、`cli/lib/core/{upstream-state,state,worker}.mjs`；如需显示同一停点，仅在 `build --plan` 的现有 preflight 接 core 只读结果。新增 `onevideo upstream plan [--json]` 和 `onevideo upstream next`：后者每次只执行一个明示的安全阶段（默认返回下一动作，外呼须显式执行），不审批、不启动 `build`。旧五种 pipeline manifest 与 mode 配置不变。

- [x] 计划列出依赖、当前 hash、候选、有效审批、花费权限、下一动作、可恢复原因；区分待生成、待挑选、待审批、已复用、已过期和阻断，输出稳定 JSON。过期不能靠手动改计划 JSON、重新请求模型、legacy command 或 worker 分派旁路。
- [x] 在启用项目复用现有签核和入口的通用读状态门，正式下游准备/编译/出片仅在其所需输入齐全且当期后消费；按 U4 所需保留「script 已审即可选材」的入口，`validate` 仍能审草案。不得让编排导入任何 command 模块，或使 QC 结果改写上游。
- [x] 测试中断后复用已接受产物/缓存；只重做改动及受影响阶段，上一版可追溯。报告分别标出检索缺件、模型错误、被否决、人审缺失、许可限制，给出手动恢复命令。移交包包括审核人、版本、证据、许可及文件清单；不自动归档原始缓存。
- [x] **机械验收：** `node --test tests/{upstream-flow,architecture,cli,orchestration,state,publish}.test.mjs`；离线跑「选题→事实→提案→稿→镜头→分镜→已有命令读入」，在每门注入缺签、上游改字节、篡改缓存或中断；验证不自动签审、不外呼、不发布，且旧工程 `build --plan` 仍只读、现有下游产物不变。`npm test` 和 `npm run typecheck` 做整库验收。架构拒绝下游读上游快照/提示词，以及新入口间的命令互调。
- [ ] **人工验收：** 用一个未参与调试的中文题，从空项目按手册走各停点；第二位审阅者能还原来源、对照稿件和发现手改影响，能停、拒绝、重审，并明确按既有下游命令而不是误以为已成片。

## U6 · 下游收尾与真实全片验收

### U6a · MediaFill 底部渐变与自动 word scrim 的采样差异

**依赖/归属：** 可独立；[Media.tsx](../template/src/components/Media.tsx) 的 `MediaFill` 已绘制从 `dim*0.6`（0%）、`dim`（60%）到 `min(0.9, dim+0.3)`（100%）的黑色渐变，默认 `dim=0.35`，不是缺一层 DOM。 [Visuals.tsx](../template/src/engine/Visuals.tsx) 把 `scene.backdrop` 交给它；[subject.mjs](../cli/lib/vision/subject.mjs) 对有颜色转换的 backdrop 用固定透射率 `1 - (dim ?? 0)`，[compile.mjs](../cli/lib/timeline/compile.mjs) 对非相对亮度分支也用该固定近似。这两个分支未按出字位置处理 bottom-dimming，缺省值也不同；`media` 等其他场景虽也用 MediaFill，不代表编译侧现有 subject 识别会命中。此项是代码可见的采样合同缺口，尚无指定失败帧的实测证明。

- [x] 先用最小亮背景夹具定位实际经 `backdrop → MediaFill` 的 word：顶部/中部/底部，默认 dim、显式 dim、`dim=0`、两画幅，有/无 LUT 与旧 luma sidecar。测背景实帧，记录色彩空间、取样区、预期与实测差异，区别上方过暗估计和下方过亮估计；没有误判则先报告覆盖范围，不宣称回归。
- [x] 让梯度参数/默认值有一个纯共享所有者（`shared/mediadim.mjs`），只改受影响的 word 亮度估算，按输出画幅和框采样位置应用渐变，顺序保留色彩转换/调色→媒体遮罩→对比度且不要二次压暗。只修确认可达的路径；`footage/parallax`、显式 `scrim`（含 0）、旧网格降级、字幕渐变/双语与 lower-third 行为保持原合同。若 `media` 等分支也需修，先给独立可达证据再扩范围。无 CLI 或 schema 迁移，旧已编译 timeline 直接播放不变。
- [ ] **机械验收：** `node --test tests/{timeline,grade,cli,architecture,render-regression}.test.mjs`；用 `onevideo stills` 和实际 `preview` 探针记录最终 PR head 的对照帧（16:9 / 9:16），覆盖灰阶/LUT 输入以及未受影响场景；保持普通字 4.5:1 / 大字 3:1 门禁和既有像素回归阈值，不为通过调低阈值。架构守卫确保模板和编译仅共用纯数学，不将探针或模板导入上游。
- [ ] **人工验收：** 查看顶部/底部关键帧及实际播放，底衬不过强、不遮事实、来源条和字幕不变色；附版本、时间戳、前后帧和 QC 报告。

**U6a 实测（基线 `3652267`）：** 取 16:9 / 9:16 的 `onevideo stills --at 0.5`，在均匀 `#f2f2f2` 背景的 x=0.76–0.84（避开字与 scrim），分别对 y=0.15/0.50/0.85 的 word 框同高像素取平均，sRGB 解码后按 WCAG 相对亮度计。下表为 16:9 的顶部/中部/底部；9:16 实帧最大差约 0.002，RGB 与旧 luma sidecar 在中性夹具上相同。保留编译缺省 backdrop dim 0.62 和 MediaFill 自身缺省 0.35。

| dim / 输入 | 原估算 | 实帧 | 修正估算 |
|---|---|---|---|
| 缺省 / 灰阶 | .107/.107/.107 | .250/.133/.031 | .250/.133/.031 |
| 0.38 / 灰阶 | .305/.305/.305 | .445/.334/.141 | .443/.333/.140 |
| 0 / 灰阶 | .888/.888/.888 | .888/.888/.556 | .888/.888/.556 |
| 缺省 / LUT | .094/.094/.094 | .217/.116/.028 | .218/.116/.028 |
| 0.38 / LUT | .265/.265/.265 | .383/.290/.123 | .384/.290/.123 |
| 0 / LUT | .768/.768/.768 | .768/.768/.479 | .768/.768/.482 |

灰阶 dim=0.38 的自动 scrim 由 .51/.51/.51 改为 .79/.59/0。两画幅 preview 探针都跑完；亮背景压力样本仍触发原有对比度门禁（修正的是背景亮度采样，不是 scrim 的绘制或强度策略）。同一旧已编译 timeline 在修正前后各 13 张实帧逐字节一致。

### U6b · 冻结基准 + 新流程实片的双画幅验收

**依赖/归属：** U6a、[A1 冻结输入](phase-a-baseline/README.md)，完整新流程验收还需 U5；触及验收证据文档与既有回归/夹具，不新增 CLI、不改 schema。现有 `voice/captions/audio/assets/timeline/review/publish/archive` 保有责任，U6b 不以跨域改码替代人审。B1 的 relay 真实可用性/费用/授权与回退仍按总纲单列，冻结基准不得为此重合成。

冻结 P0 本轮的[机械证据与未覆盖项](u6b-p0-acceptance.md)单列，不代表下列验收完成。

- [ ] **机械验收：** 恢复冻结 P0 副本复核输入清单/环境；另以 U5 审过的题实际走一份生产。给横版 `validate --need-timings`、`preview`、人签 preview、正式渲染、`qc`；给 9:16 独立渲染和 `qc --aspect 9:16`，按 D3 跑 `node template/render-regression.mjs --p0-portrait <冻结副本>`。记录提交、渲染器/字体、MP4/timeline、预览证据、WAV/48 kHz 分轨/母带、字幕与 QC hash。检查无黑段/冻结/掉句、证据可读、响度/真峰、变体 caption 对位及实际构图，不用局部片段替全片。依 [QC 阈值](qc-thresholds.md)保留 warn/fail/未覆盖。
- [ ] **机械验收：** 用隔离副本验证主片及变体无当期 review、换文件或字幕错版时不得作为已验收交付；验证实际发布包清单、来源/描述、格式和 SHA-256，归档只走已有许可路径。用 `tests/{publish,publish-web,state,archive,renders}.test.mjs` 回归；保留架构检查，不增加任何人为签核旁路。
- [ ] **人工验收：** 逐张审实际 QC 帧并从头到尾看/听横竖成片；移动设备全屏及耳机复核。按 B2/B5、C2/C3、D3、E3 核对读音、停连、BGM/SFX 是否遮人、剪辑节奏/色彩、数字与实证画面、字幕/来源条/水印安全区；声音导演按既有同响度比较，不拿技术报告替主观听感。
- [ ] **人工验收：** 按 F1/F2 逐画幅核实际 MP4、字幕及许可，逐项比对素材、音色、曲库、AI 披露与权利，未知标未知并阻断公开分发。记录审核者、版本/hash、范围、时间点、结论及可接受告警理由；人审后才用 `approve review` / `approve review --aspect 9:16`。没有许可或未完整看/听则标未覆盖；不把 G7 或私用演练冒充发布许可。

## 结项与派单规则

- 每一 PR 提供负责人、基线与派单依赖、改动范围、兼容性证据、命令/报告、负例和手工验收责任人。代码 PR 按总纲跑 `npm test`、`npm run typecheck` 和对口回归；外呼/实片另列，不进入默认离线 CI。涉及视觉、时序或声音的修订在最终 PR head 重渲相关输出并留证。
- 只有对应证据能复查才勾 TODO；机械完成、人工通过、合法可发布是三个独立结论。遇到 source 缺件、未批准付费、许可或人工拒绝时就停，优先修合同/人工决策，不让编排补造证据、签核或循环重跑。PR 由 mango 审阅并决定是否合入；出包与对外发布另行确认。
