# 上游管线 · 从素材搜集到已审分镜

## 现状与目标

[U0–U6 开发计划](../upstream-dev-plan.md)是详细待办和合同，[操作与交接手册](../upstream-production.md)是执行入口。已有 U0–U5 的版本化候选、干跑、选择/重放、状态与当期审批停点；U6a 的采样代码已落地，冻结 P0 仅有[部分机械证据](../u6b-p0-acceptance.md)。目标是让第二位审阅者从已选题重放到分镜、能核证据和合法使用范围，过期时安全停止，不把候选当事实或成片。

## 模块边界

`cli/lib/{topic,research,script,shotplan}` 只引 `core/llm/prompts`（及纯 shared），彼此不 import，不引审批状态或直接写项目文件。`cli/commands/upstream.mjs` 串接候选，`core/upstream-state.mjs` 负责锁、指纹及原子应用约束；审批由现有入口及 `core/state.mjs` 持有。下游只读正式 `plan/` 文件和通用 core readiness，不读私有缓存、生成提示词、专用状态或上游领域。渲染只看 v1 时间线，不读选题或原始证据数据。

## Schema 与兼容合同

- 明确在支持的 `documentary` / `data-explainer` / `code-footage` 非虚构工程开启 `directorIntent` 并配置 `upstream: {version: 1, projectId}`；项目身份稳定且不在不同项目间重用。未配置保持旧流程、manifest、审批及哈希；不改 `timeline.version`。
- 先登记 [采集素材](../../schemas/materials.schema.json)，再选题。research 和 script 绑定 `plan/materials.json`；研究来源 URL 必须已登记。依 [`upstream-run`](../../schemas/upstream-run.schema.json) / [`upstream-inputs`](../../schemas/upstream-inputs.schema.json) 的 v1 合同记录输入/产物原字节 SHA-256 与目标基线。选中链为 topic → research → proposal/intent → script → shots → storyboard，最后按批准资产锁定。候选及选中索引不替代正式脚本/分镜，变更仅使有依赖的签核过期。合法冻结摘要与私有原文分开；分享私有快照需许可。应用未完成停在 pending，由手册恢复，不跳锁。
- `onevideo upstream plan` / `next` 默认只读；`next --execute <stage>` 只做一步，不 apply/approve，不自动联网（外呼需 `--allow-network` 并受成本约束）。已审 script 可准备素材，正式下游准备和出片凭当前正式分镜及相关审批；worker 不绕过。
- `onevideo upstream script --review` 输出 Markdown 文案、逐场事实与证据、素材署名及审阅版本；人工确认后才运行 `onevideo approve script --reviewed <hash>`。哈希覆盖正式稿和已选输入索引。

## 分阶段 TODO 与验收

- [ ] **U0 收尾。** 冻结有再分发许可的正常/冲突证据包，包含中文数字/专名、跨期统计、未核图片，保留旧非虚构和旧 story/shorts 的兼容夹具。
- [ ] **U1–U4 人审。** 按手册逐关核选题、来源冲突、导演提案、朗读稿、镜头事实与授权，试一次否决并重提，以及同声轨的两画幅意图；分镜人工签核，不把模型排序当结论。
- [ ] **U5 恢复与交接。** 用未参与调试的新中文题按手册演练停点、断开、复用和手改过期；第二人以合法副本追查引用/选材，不补写审批或哈希。把 `ready` 交给既有下游入口，不宣称已出片。
- [ ] **U6 跨线收口。** 跟进[滤镜的 U6a](grading.md) 实帧/探针验收；另走 U6b 的冻结 P0 + 新题双幅整片、版别审批/出包负例和实际许可。冻结样片的证据不能替代新题或人工逐片验收。
- **机械门：** `node --test tests/{architecture,upstream-state,upstream-topic,upstream-research,upstream-script,upstream-shotplan,upstream-flow,state,orchestration,publish}.test.mjs`；离线正常和负例，确认候选重放无请求、缺签/篡改/旧输入阻断，手写工程仍能准备与编译。U6b 实际画面像素、听测和 QC 按各对应管线，未跑不算覆盖。
- **人工门：** mango 或指定第二审阅者独立核来源字句、统计单位/范围、许可、文案、分镜和交接清单；锁定实际版本，能说明每个拒绝和保留项。签的是已应用正式产物，不是候选或 QC 推断。

**非目标：** 自动批准/买素材/合成音频/渲染、循环修片、自动发布、以原文缓存或猜测填补不可审证据。
