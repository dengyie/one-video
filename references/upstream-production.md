# 上游制作与交接（U5）

只为开启导演意图的非虚构 `documentary` / `data-explainer` 工程启用：在 `onevideo.json` 设置 `directorIntent: true` 和 `upstream: { "version": 1, "projectId": "<本工程唯一的稳定 ID>" }`。移动工程时保留 ID；复制为新工程时另用 ID，不套用旧候选。未启用上游的工程沿用原流程。

## 每次只走一步

先运行 `onevideo upstream plan` 或 `onevideo upstream next`。两者只读，无外呼；`--json` 给出 v1 报告，包括阶段依赖、产品/输入的预期与当前 SHA-256、有效签核、缓存状态、预算权限和下一步命令（参数数组，不是可执行脚本）。`reused` 表示本阶段已应用且所需签核有效；`awaiting-selection` 和 `awaiting-approval` 必须停下来交给人。不要把 `stale`、`blocked` 或一次成功重放当作当前签核。

| 停点 | 人工操作 |
|---|---|
| 素材搜集 | 先运行 `onevideo upstream materials run --import <manifest.json>`。按 [素材 schema](../schemas/materials.schema.json) 记录游戏截图、官方图、素材图、网页、论坛和网络信息，附原始 URL、署名、许可和要点。有合法本地副本才填 `localPath`。 |
| 选题 | 写 `brief.json`；确认费用政策后运行 `onevideo upstream next --execute topic --brief brief.json --allow-network`。阅读候选，显式 `onevideo upstream topic --apply <run-id> --select <topic-id> --reason "选择理由"`。 |
| 事实 | 按 [research-sources schema](../schemas/research-sources.schema.json) 写来源工作表（默认 `plan/upstream/evidence/sources.json`），优先用已获许可的本地快照。运行 `onevideo upstream next --execute research`（或加 `--sources <file>`），核对证据、口径、截止日和未决项。只有明确允许的公开免费抓取才可显式加 `--allow-network`。人工应用候选并签 `approve research`。 |
| 提案 | `onevideo upstream next --execute proposal`。核对提案及导演意图的事实 ID；人工应用，再签 `approve proposal`。可用 `--import <file>` 导入人工提案。 |
| 稿件 | `onevideo upstream next --execute script --import <script-draft.json>`。人工应用后执行 `onevideo upstream script --review > script-review.md`，把文案、每场事实的来源及素材清单交给人。核对叙事起伏、事实、字幕与读音；只有明确同意后才执行审阅稿末尾的 `onevideo approve script --reviewed <hash>`。显式 `--allow-network` 可走授权模型，非默认。 |
| 镜头 | `onevideo upstream next --execute shots --import <shot-plan.json>`。检查横幅与竖幅意图、数据呈现、素材需求和非事实示意，人工应用镜头方案；无单独的 `approve shots`。 |
| 素材 | 已审稿即可使用既有 `assets suggest` / `assets fetch`，不必等分镜。人工核对许可与锁定的文件，签 `approve assets`。 |
| 分镜 | 写 [selection.json](../schemas/storyboard-selection.schema.json)，绑定 `plan/upstream/shots.json` 的原字节 SHA-256，显式选择每场的素材或代码视觉。运行 `onevideo upstream next --execute storyboard --import selection.json`，人工应用并签 `approve storyboard`。 |

`next --execute` 只生成报告所指的一个阶段的候选，不应用、不签核。已有可复用的当期候选时，先审它而不是再发一次请求。拒绝则不应用、不签核；可保留记录并用该阶段的独立命令制作一个新候选，例：`onevideo upstream script --import revised-draft.json`。使用 `onevideo approve <stage> --reviewer "审核人" --note "审核范围/限制"` 记录签核人；旧记录未留姓名时不得推断签核人。

### 采集与许可

- 从 [宝可梦采集示例](../examples/leap-year-intent/pokemon-materials.example.json) 复制一份项目内的导入文件作为格式参考，按实际主题替换。截图、官方图和论坛可登记为线索；未确认许可的素材不要下载、转载或放进 `plan/assets.json`。采集不替代成片素材审批，也不把社区讨论当事实。
- `onevideo upstream materials add --import <source.json>` 增补一条，`onevideo upstream materials list` 查看；带 `--import` 的 `run` 替换整份清单。可用 `run --query "Pokémon Red and Blue" --allow-network` 从 Wikimedia Commons / Openverse 追加图片线索（只记录来源，不下载）。网页和论坛由人主动搜集和登记；不会自动爬取。需要本地路径时使用项目内的 `materials/`，不接受符号链接。
- 事实工作表中每个来源的 URL 必须已在清单中。HTML、论坛等如要取证，优先使用有许可的本地纯文本摘录，遵循 [许可规则](licensing.md)。脚本用通过核查的事实，不直接把素材笔记当作旁白。
- 归档保存清单，不上传 `materials/` 下的参考副本；这些副本缺失不会阻止恢复后的工程。实际选入分镜的媒体仍由既有素材审批锁定，并按其正常路径归档。
- 修改素材清单后，因研究和文案绑定其原字节，要从研究重新生成、应用及审阅，无需重选已有选题。已有启用 upstream 的工程升级也先搜集，再从研究重做；旧研究或文案候选没有这份材料依赖，不能直接用于新流程。稿件或已选输入改变后，旧稿的审阅码不能签新稿。未签稿不能进入镜头方案、分镜、实际配音或渲染。

## 恢复与过期

- **可复用候选：** 用 `onevideo upstream <stage> --replay <run-id> --json` 核对冻结投影，结果一致且当前输入和基线未变才可人工应用。旧候选保留；未选候选及其缓存不改变已应用分支的签核。
- **检索缺件、许可限制或冲突：** 查看 `retrieval-missing`、`license-restricted` 或 `evidence-unresolved` 及对应候选的证据记录。恢复有许可的原字节，或改用经审核的新来源/口径并重新运行 `onevideo upstream next --execute research --sources <file>`；不能补齐时停下来，不假设许可或把无法核对的说法当事实。
- **模型错误或费用不明：** 查看 `model-error`、`provider-blocked`、`rejected` 和 `cost`。人工修复输入/配置并核对账本后，重新显式执行一步。选题模型超时或输出截断时，可分别设置 `llm.topicTimeoutSec`（1–180 秒，默认 60）或 `llm.topicMaxTokens`（512–24000，默认 6000）；仅影响新请求。稿件和镜头可以改用 `--import`。不要切换模型规避预算，也不要把新请求当作重放。
- **过期、被编辑或缓存被篡改：** 对照报告的 `expected` / `current` 和上一版记录。可以从可信副本原样恢复后再次运行 `onevideo upstream plan`；要保留手改，先另存为可审查的独立草稿，并恢复正式文件的已选基线，再通过对应阶段的 `--import`（事实用 `--sources`，选题用 `--brief`）生成并查看差异，人工应用和重审。不要修写哈希、签核或索引来「消除」过期。被选素材单独换字节时，重审素材与分镜，不重做事实或稿件。
- **应用中断或锁冲突：** 先停，不用 `--force`。确认没有本地或 worker 正在写；保留 `plan/upstream/pending.json` 与现场副本。按其 `base` 从可信备份核对并恢复整套旧产品及选中索引（原先不存在的文件恢复为不存在）。仅在整套恢复完成并确认无人持锁后移除遗留的 pending、临时文件与锁，然后运行 `onevideo upstream plan`；无法恢复则保持阻断，交人工处理。未提交的候选目录可留作诊断，不能当有效候选。

## 交给下游

`ready` 只表示上游已审，**不表示已生成成片**。供接手人使用的清单可由人工导出，例如 `onevideo upstream plan --json > upstream-handoff.json`。其中 `handoff` 列出选中 run 和规则版本、签核人及签核 hash、来源许可、选中素材许可和文件 SHA-256。核对清单及正式产品；标注 `private` 的是复查所需的本地依赖，不是可上传资料。分享前复查许可和签核备注；不得默认发送 `.onevideo/upstream/` 中的原始快照或响应。缺合法副本的接手方需重新复查证据。

接手人手动运行 `onevideo build --plan`，再按需选择 `onevideo build --mode preview` 或独立的语音、时间线、预览命令。人审预览后运行 `onevideo approve preview`，再手动 `onevideo render` 和 `onevideo qc`。另行人工决定是否审批整片审查与发布。上游不启动任何这些命令，QC 也不会触发上游改稿或重新渲染。上游过期时，`validate` 仍可检查草案，但正式下游执行会停止；`--force` 和远程 worker 都不能绕过签核。
