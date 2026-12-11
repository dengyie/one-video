# 阶段：proposal — 选题提案

**产物**：`plan/proposal.md` · **需审批**（shorts 仅在开启 `directorIntent` 时需要提案）

一页纸，让用户在花任何渲染成本之前确认“讲什么、怎么讲”。

## 导演意图

空白项目默认开启 `"directorIntent": true`，已有项目可在 `onevideo.json` 中主动开启。开启时，除了下方提案，还要写一页 `plan/intent.json`（见 `schemas/intent.schema.json` 和 `examples/leap-year-intent`）：

- `audience`：谁在看，已经知道什么；`promise`：看完能回答什么。
- `thesis`：一句话给出结论和适用边界；`tone`：叙述语气。
- `keyClaims`：支撑结论的 fact ID 清单。每个 ID 在 `plan/research.json` 对应唯一一项，填 `scope`（对象、时间、口径）和 `source.locator`（原文页码、段落或表格行）。

用户用 `onevideo approve proposal` 一并签核提案、意图和事实底稿；改任一文件都要重新签核。未签核时 `build --plan` 显示停点；正式 `build`、素材 suggest/fetch、实际 TTS、timeline、preview、stills 和 render 会拒绝启动，`validate` 仍可检查草案。老项目不设置该开关即可沿用原流程。

没有事实需要溯源的虚构故事（`"fiction": true`），请在 `onevideo.json` 中设置 `"directorIntent": false`。若流水线有 proposal 阶段，只需提交 `plan/proposal.md` 审批，不需要意图或事实底稿。`soundDirection` 可以保持开启。

## 模板

```markdown
# 提案：<标题>

- **角度**：一句话说清这条视频的观点或悬念。
- **受众**：谁看、需要多少背景知识。
- **长度 / 画幅 / 风格**：约 N 秒 · 16:9 · midnight-data
- **结构**：钩子 → … → 收束（每段一行：观众此刻的问题 → 这段怎么回答 → 计划用的场景类型）
- **数据纪律**：数据来源构成、哪些数字只是媒体转述
- **不做什么**：明确排除的话题（防止脚本跑偏）
```

## 按观众的问题排结构

不按“我要讲哪些点”排，而按观众脑子里依次冒出来的问题排。每一段回答上一段留下的那个问题，回答完自然引出下一个：

| 观众此刻在想 | 这一段做什么 |
|---|---|
| 这是什么？跟我有什么关系？ | 钩子：反常识的数字或冲突，3 秒内抛出 |
| 真的假的？到底多大？ | 给证据：原始数字、对比、实拍 |
| 为什么会这样？ | 讲机制：拆成一两个原因 |
| 可是…不是…吗？ | 转折：回应最可能的质疑 |
| 所以呢？ | 收束：一句可以带走的结论 |

写完结构，把每一段的问题连起来读一遍：如果读起来像一段自然的追问，结构就成立；某一段答不出“观众此刻在问什么”，就删掉或并进别的段。这些问题会写进 script 的 `question` 字段。

## 原则

- 结构按 beat 走：`hook → setup → build → turn → climax → landing → credits`，不必每个都有，但 hook 和 landing 必须有。
- 前 3 秒必须给出问题或反常识数字。
- 长度先按 `targetSeconds` 定，脚本阶段用 budget 门控对齐（每秒约 4.8 个音节）。

审批：`onevideo approve proposal`。

### 已启用 upstream 的项目

当期 research 签核后，运行 `onevideo upstream proposal [--plan]`。生成的草案只引用已审事实；用 `--replay <run-id>` 离线复核，用 `--apply <run-id>` 明确采用，不写审批。以上均接受 `--json`。

人工改稿可通过 `onevideo upstream proposal --import <file>` 生成一个新候选：JSON 包含 `proposal`（Markdown 字符串）和 `intent`（对象，或需保持原字节时用 JSON 字符串）。应用不会覆盖已手改的不同字节，且引用仍须指向当期已审事实。最后由人检查提案有没有越过证据，并运行 `onevideo approve proposal`。
