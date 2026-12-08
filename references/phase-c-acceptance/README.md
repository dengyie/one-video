# Phase C｜混合视觉、主题调色与转场验收证据

实测源码版本：`b15d40d`（`origin/main`，含 PR #117/#118）及本目录所在 PR 的改动。P0 冻结输入按 [Phase A 恢复步骤](../phase-a-baseline/README.md#a1恢复与复跑)恢复，41 项 SHA-256 与 780 帧序列摘要全部一致。本包是机器验收与静帧检查记录，**不是**人工连续观看，也不是发布授权。

## 证据类别

| 类别 | 含义 | 本包是否覆盖 |
|---|---|---|
| 机器验收 | 测试、门禁、schema、对比度探针和账本输出 | 是 |
| 静帧检查 | 智能体逐张查看 `onevideo preview` 预览格（每镜 0.3/0.8 处） | 是 |
| 人工连续观看 | 有人完整播放横版/竖版成片并记录意见 | **否**，未发生；归入 E3 |

## C1｜四类素材受控混剪

验收副本从 [mixed-source](../../examples/mixed-source/README.md) 复制，只在副本中追加 `horizon-drift`（以 `horizon` 为首帧的生成视频，`generate.from: "horizon"`），并把第三镜改用它。实拍和档案照用 P0 冻结文件，由本地模拟 relay 以原 URL 路径提供；生成图与生成视频是本地合成的确定性示意媒体（`mock-horizon.png` SHA-256 `809bea2e…2b63fd`，`mock-horizon-drift.mp4` SHA-256 `891dea24…f63dc742`，均不入库）。全程未连接任何付费 provider。

### 实际镜头

| 镜头 | asset ID | 类型 / via | 入–出点 | 横版 16:9 | 竖版 9:16 | 来源 · 作者 · 许可 |
|---|---|---|---|---|---|---|
| `launch` 横 0–8.00 s / 竖 0–8.50 s | `launch` | 实拍视频 / `url` | 原片 103 s 起（冻结文件即 103–129 s 段，`clip: [0, 26]`），各用前 8.0 / 8.5 s | 全幅 | 横画面完整居中，上下为同片模糊底，不裁主体 | [Commons](https://commons.wikimedia.org/wiki/File:Apollo_11_launch,_video_of_engines_at_500_fps_(camera_E-8).ogv) · NASA/Kennedy Space Center · Public domain |
| `bootprint` 横 8.00–15.83 s / 竖 8.50–16.83 s（0.6 s fade 入） | `bootprint` | 档案照 / `url`，3930×3930 | 静帧 | `contain`，左右留黑 | `cover`，无黑边 | [NASA as11-40-5877](https://images.nasa.gov/details/as11-40-5877) · NASA · Public domain |
| `horizon` 横 15.83–24.23 s / 竖 16.83–25.83 s（0.7 s fade 入） | `horizon-drift`（成功态）| AI 视频 / `generate`，1280×720 | 6 s 源片 | `contain` | `cover` | grok-imagine-video · `generated`；首帧来自 `horizon` |
| 同上 | `horizon-drift`（回退态）| AI 图替身 / `still`，1536×1024 | 静帧 | `contain` | `cover` | gpt-image-2.5 · `generated`；`fallback.from: "horizon"`，原因 HTTP 429 |
| （首帧素材） | `horizon` | AI 图 / `generate`，1536×1024 | — | — | — | 提示词写明 “not a historical photo or a photoreal rendering” |

真实/示意分开：两项档案素材保留 URL、作者、许可；两项生成素材 `license: "generated"`、作者为模型，旁白以“想象一下”引入，片尾署名由时间线 `assets.*.credit` / `generated` 区分。完整字段见 [成功态清单](c1-assets-clip.json)、[回退态清单](c1-assets-fallback.json)和 [时间线摘录](c1-timelines.json)。

### 成本阻断与回退（[逐阶段记录](c1-fetch-phases.json)）

| 阶段 | 配置 | 发出的请求 | 结果 |
|---|---|---|---|
| 1 free-only | `spendPolicy: "free-only"` | 仅 2 个档案 GET | 两项生成被拦在发送前；没有图库搜索补位 |
| 2 预算过小 | 预算低于图像单价 | 无 | 图像在发送前被拒；视频缺首帧不发 |
| 3 视频缺单价 | 无 `video/grok-imagine-video` 费率 | 1 个图像 POST | 视频未发送，按 `generate.from` 落静帧替身 |
| 4 视频 429 | 预算 $1 | 1 个视频 POST | 账本 `uncertain` 继续占预算；静帧替身保留来源与尺寸 |
| 5 重试被占额阻断 | 预算仍 $1 | 无 | `uncertain` 预留未释放，不重发 |
| 6 重试成功 | 预算升至 $1.5 | 视频 POST + 轮询 + 下载 | `horizon-drift` 变为生成视频，替身被替换 |

每阶段清单的 schema 校验错误数均为 0。

### 预览与对比度

四个状态（成功/回退 × 16:9 1280×720 / 9:16 1080×1920）均跑 `onevideo timeline` + `onevideo preview`，旁白时长用测试辅助的估算值（未跑 TTS），竖版字幕断句更短故总长 25.8 s（横版 24.2 s）；字幕对比度探针全部通过（最差 13.94:1，门槛 3:1，见 [c1-contrast.json](c1-contrast.json)）。预览格按镜头顺序标注时间，可定位每个用到的镜头：

- 成功态 [16:9](c1-sheet-clip-16x9.jpg) / [9:16](c1-sheet-clip-9x16.jpg)
- 回退态 [16:9](c1-sheet-fallback-16x9.jpg) / [9:16](c1-sheet-fallback-9x16.jpg)

静帧检查结论：发射画面对应“土星五号托着阿波罗十一号升空”，靴印照对应“镜头里只剩一枚靴印”，示意画面只在“想象一下”之后出现；竖版靴印改 `cover` 后无黑边、靴印未被字幕遮挡；示意图的地球与靴印在竖版中心裁切后仍都在画内。

### 已知警告（未调高门槛）

- `[rhythm]` `bootprint` 静照段：横版 11.3 s 起 4.5 s、竖版 12.1 s 起 4.8 s 无新内容（竖版建议在“留在一层灰色的月尘里”处加 cue）。样片原有问题，记录在此，留给 C3 统一处理。
- `[budget]` 24 s 对目标 28 s；`[timeline]` 无 BGM；`[density]` 7.4 个素材/分钟：验收副本未配乐、未扩充素材，与 C1 判定无关。
- 回退态额外有 `[assets]` 替身警告，提示 `onevideo assets fetch --only horizon-drift` 重试，符合预期。

### 回归

- [generate](../../tests/generate.test.mjs)：四类素材混剪——free-only 放行档案 URL、生成不发请求；记录档案图尺寸；缺费率不发视频；429 后 `uncertain` 占预算、替身保留来源/尺寸并触发资产门禁警告；放宽预算后重试成功。
- [suggest](../../tests/suggest.test.mjs)：同一 ID 的档案候选保留许可/作者/出处，AI 静帧另起 ID、不继承档案字段、提示词不复述检索词。
- [schema](../../tests/schema.test.mjs)：混剪清单的 `clip`、`via: "still"`、`generate.from` 与 `fallback` 结构合法，缺 `fallback.from` 或未知字段被拒。
- 代码：[`fetch.mjs`](../../cli/lib/assets/fetch.mjs) 每次取得静帧都用 ffprobe 记录实际宽高（重取后不沿用旧尺寸），使横竖裁切与短边门禁对 URL 图片和生成图同样生效。

### 仍需人工

人工连续观看两种画幅成片、判断 fade 节奏与示意段是否“像史料”，未做；按 [E3](../master-dev-plan.md) 处理。
