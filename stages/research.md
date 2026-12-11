# 阶段：research — 事实底稿

**产物**：`plan/research.json`（schema：`schemas/research.schema.json`） · **需审批**

视频里每一个数字、每一句断言都要能追溯到这里。脚本阶段只能引用这里已有的事实。

虚构故事（寓言、剧情短片）没有要溯源的事实：在 `onevideo.json` 写 `"fiction": true`，本阶段变为可选（status 显示 ◌ optional），numbers 门控不再提示缺 research.json。故事里引用了真实数据时，照常写 research.json，门控照常核对。

## 做什么

1. 把选题写成一个**可回答的问题**（`question`），例如「一家造火箭的公司凭什么值一万多亿美元？」。问题决定取材范围，不相关的数据一律不收。
2. 定 `asOf`（数据截止日，`YYYY-MM` 或 `YYYY-MM-DD`）。涉及“当前”“最新”的数据，以此为准。
3. 检索。优先级：一手（公司公告、监管文件、统计局、论文）> 权威媒体（Reuters/Bloomberg/新华社…）> 聚合站。同一数字至少找一个一手或权威来源；只有聚合站来源时 `confidence` 标 `reported` 或 `estimate`。
4. 每条事实写成一个 `fact`：
   - `claim`：一句完整中文陈述，**数字用与旁白一致的写法**（`857亿美元`、`19%`、`2026年6月12日`）。门控按归一化字面匹配，`85.7 billion` 匹配不到旁白里的 `857亿`。
   - `value`/`unit`：机器可读的数值（图表用），如 `85.7e9` + `USD`。
   - `quote`：需要原话时放原文。
   - `source`：`title` 必填，尽量给 `url`、`publisher`、`date`。
   - `confidence`：`confirmed`（一手/多源一致）· `reported`（单一媒体转述）· `estimate`（推算/区间）。
5. 无法证实或相互矛盾的，写进 `openQuestions`，不要写进 facts。
6. 旁白里会出现、但不是事实的数字（“36年后”这类由日期推出的算术）放 `allowNumbers`，并在提案里说明来由。

## 门控

- `onevideo validate`：schema 检查；脚本写好后，`numbers` 门会核对旁白中每个多位数字是否出现在某条 fact 的 claim/value/quote 或 `allowNumbers` 中。
- 单个数字（0–9）不检查；百分比、金额、年份都检查。

## 交审

给用户看：问题、asOf、事实表（claim + 来源 + 置信度）、openQuestions。用户确认后：`onevideo approve research`。之后再改 research.json，状态变为 `stale`，需要重新审批。

## 已启用 upstream 的项目

先应用 U1 选题，再填写 v1 [来源核查表](../schemas/research-sources.schema.json)：

- `asOf` 和观测日填 `YYYY-MM-DD`；来源作者或发布日期未知时填 `"unknown"`。逐项填写原出处，转载用 `kind: "reprint"` 和 `origin` 指回原出处 ID。
- 同对象、地区、时期、指标、观测日的观测放进一个 fact；单位、分母和基期都要写明，不适用时写“不适用”。`key: true` 表示没有这条证据就必须停。同一时期的不同观测日分别记录。对相反的证据标 `relation: "counter"`。
- 原文默认使用放在 `.onevideo/upstream/sources/` 下的 UTF-8 纯文本快照（PDF/网页可在许可允许时人工提取纯文本）。定位含页/段/表标签与从零开始、左闭右开的 UTF-16 文字偏移。引文须包含完整的行、定位标签以及带单位的原始数值；文字事实用 `valueKind: "text"` 和单位“不适用”，`raw` 须出现在引文中。推算可使用 `difference` 或 `percent-change`，输入先列同口径的两个事实 ID（从早到晚）；不开放无出处数字。
- 填写许可条款与 `excerpt`（引用权限）、`snapshot`（保留快照权限）。只有核实原文可公开访问、免费且允许自动获取与所声明用途时才填 `access: "public-free"`；此模式只接受无凭据/查询参数的 HTTP(S) 纯文本正文，不接受搜索摘要、付费墙或需要登录的页面。无合法快照的运行标记不可完整重放，停下来人工复查。

```sh
onevideo upstream research --sources research-sources.json --plan --json
onevideo upstream research --sources research-sources.json
onevideo upstream research --replay <run-id>
onevideo upstream research --apply <run-id>
# 人工核对原文、许可、出处链、冲突及未决问题后：
onevideo approve research
```

不传 `--sources` 时读 `plan/upstream/evidence/sources.json`。应用只固定事实与证据索引，不签核。原文缓存不默认归档；只把许可允许的短引文与出处索引归档。

## 常见错误

- 用记忆补数字。没有来源的数字一律不进视频。
- 把不同口径混在一起（名义 vs 实际、含/不含超额配售、财年 vs 自然年）。口径写进 claim。
- 时效：市值、估值、排名这类会变的数，claim 里写清日期。
