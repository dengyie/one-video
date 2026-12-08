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

## C2｜主题与轻量调色隔离

输入：P0 冻结时间线（16:9，`paper-documentary`，原本无 `grade`/`look`），在 P0 副本上只改 `onevideo.json` 的 `style`/`grade`/`look`/`watermark` 与 `plan/assets.json` 中 `bootprint-photo` 的 `grade`，旁白/WAV/时间轴不动。每个变体在基线检查点 212/635/744/1012/1110 以固定浏览器（`regression-browser.mjs`）出 1920×1080 PNG，并带探针再出一份文字框与去文字背景帧，然后跑 `onevideo preview` 取真实帧对比度。脚本：[frames.mjs](c2/frames.mjs)、[variants.sh](c2/variants.sh)、[analyze.py](c2/analyze.py)；数值：[c2-results.json](c2-results.json)；对照格：[c2-sheet.jpg](c2-sheet.jpg)。

“开”= 项目 `{"preset":"archival-warm"}` + 素材 `bootprint-photo` `{"preset":"archival-clean","exposure":0.05}`；FilmLook = `{"grain":0.3,"vignette":0.4}`。

### 兼容（未启用或关闭）

| 变体 | 与冻结基线 PSNR（5 帧） | 互相比较 |
|---|---|---|
| `grade` 缺省 | 39.59–43.18 dB（≥ 38） | — |
| `grade: false` | 同上 | 与缺省逐像素相同 |
| 项目 `{"preset":"none"}` + 素材仍带 grade | 同上 | 与缺省逐像素相同（`none` 压过下层） |

与基线不是逐像素相同，是本机重渲染与冻结 PNG 的既有差异，三种写法给出同一结果，门槛未改。

### 媒体调色只染媒体

| 对比 | 无媒体帧 744/1012/1110（章节卡、图表、收尾） | 媒体帧 212/635：文字字形像素最大差 | 字幕框变化像素 |
|---|---|---|---|
| paper 关→开 | 逐像素相同 | 3/255（字形边缘透出调色后画面） | ≤ 0.2% |
| print-archive 关→开 | 逐像素相同 | 2/255 | ≤ 0.4% |
| paper + FilmLook 关→开 | 逐像素相同 | 3/255 | ≤ 0.1% |
| 水印（右上角徽章）关→开 | 逐像素相同 | 字形 3/255；玻璃底 7/255（半透明，透出下方画面） | — |

图表与来源条（“数据来源：NASA”、“NASA 月面照片 / 档案编号”）、字幕和水印的自身颜色不随 grade 变化；静态守卫见 [grade 测试](../../tests/grade.test.mjs) 新增用例：`template/src` 里只有媒体渲染组件读 `grade`，`Visuals.tsx` 只把它传给 `MediaFill`。

FilmLook 是整片层：grade 关闭时单开 FilmLook 也会改变字形（最大差 50/255，图表帧 PSNR 约 40 dB），且与 grade 开/关叠加后无媒体帧仍逐像素相同，两层互不依赖。

### 主题与对比度

`print-archive` 相对 `paper-documentary` 改变的是表面、文字和图表配色（来源条浅纸底深字），媒体本身不变。9 个变体 `onevideo preview` 对比度全部通过、0 失败：paper 最差 4.41:1、print-archive 5.43:1、加 FilmLook 4.38:1，均为开场小字，门槛 3:1；grade 开/关不改变最差值。

### 仍需人工

“曝光/色温切换不刺眼”只能靠连续播放判断；本次只做了静帧对比，**未**有人连续观看，按 [E3](../master-dev-plan.md) 处理，故 C2 勾选项保持未勾。另：本次只用了 P0 的 16:9，未在 C1 竖版时间线上重复。

## C3｜证据配方节奏与编辑意图转场

输入：P0 冻结项目的副本，旁白 WAV 与字幕时间不重新合成。脚本：[build.mjs](c3/build.mjs)（建副本）、[analyze.mjs](c3/analyze.mjs)（时间线比对）、[stills.mjs](c3/stills.mjs)（固定浏览器出 PNG）、[run.sh](c3/run.sh)（整套重跑，任一步失败即停）；数值：[c3-results.json](c3-results.json)；静帧：[配方](c3-sheet-recipes.jpg)、[转场](c3-sheet-transitions.jpg)。

### 长旁白揭示 + 短卡复核（`split` 副本）

P0 的 `dates` 是一个 `bar-compare` 念完四句（13.4 s），rhythm 门禁报“34.1 s 起 5.6 s 画面无新内容”——就是最后一句口径说明。副本把它拆成两场：前三句用 [`documentary-verify-reveal`](../../library/recipes/documentary-verify-reveal.json)（`dates`），第四句用 [`documentary-verify`](../../library/recipes/documentary-verify.json) 短卡（`dates-verify`）。音频是原 `dates.wav` 在 8.0 s 句界处按采样点精确切成两段（192000 + 98846 = 原 290846 个采样，无重复）（第三句 4.74–8.00 s、第四句 8.00–11.66 s），时间戳按切点平移；因场景拆分，`timings.json` 的行 hash 按拆后的文本用 `timingHashes` 重新计算，未调用 TTS。

| 场景 | 时长 | 定位→揭示→复核节点（场内秒） | 最长无新内容 | 出处条 |
|---|---|---|---|---|
| P0 `dates`（单卡） | 13.43 s | 标题 0 → 4 天 3.05 → 8 天 6.09 → 口径句无画面变化 | 5.63 s（门禁报警） | 0.6 s 起“数据来源：NASA” |
| `dates`（reveal） | 8.67 s | 标题与空轴 0 → 4 天 3.05 → 8 天 6.09 | 3.05 s | **无** |
| `dates-verify`（短卡） | 5.43 s | 日期差卡 0 → 来源条 0.6 → “≠ 精确航时”1.63 | 3.80 s | 0.6 s 起“数据来源：NASA / 口径：日历日期差，不是精确飞行时长” |

对比度（`onevideo preview` 真实帧）：`split` 与 `intents` 均通过、0 失败；新短卡最差为“精确航时”4.26:1，reveal 条形图文字 5.92:1，门槛 3:1。

拆分后 rhythm 警告消失，没调高 4.5 s 门槛；前四场时间与 P0 完全相同，整片多 20 帧（两场各自的 hold）。条形按 4 : 8 等比例从零起画（见静帧 2、3）。

发现：reveal 配方本身不带出处条，数字在屏上 8.7 s 才在短卡里出现“数据来源”。P0 原卡是有的。是否给 reveal 配方加 `source` 变量（会改配方必填项和 [library 测试](../../tests/library.test.mjs)）留给作者决定，本次未改配方。

### 四种转场意图（`noenter` / `intents` / `precedence` 副本）

`noenter` = P0 去掉 `launch`/`bootprint`/`dates` 的手写 `enter`（对照）；`intents` = 再在下一场写 `transitionIntent`；`precedence` = 在 `intents` 上恢复手写 `enter`、给 `bootprint` 加 `exit: "cut"`，并让 `dates` 手写 `{"type":"dip","duration":2}`（60 帧）。

| 交界 | `intents` 结果 | `precedence` 结果 | 40% 上限 |
|---|---|---|---|
| opening→launch | `same-space` → fade 15 帧 | 手写 `enter: cut` 压过意图 → cut | 51 |
| launch→bootprint | `evidence-drill` → through 24 帧 | 手写 fade 0.45 s 压过 → fade 14 帧 | 112 |
| bootprint→chapter | `chapter-break` → wipe 15 帧 | 上一场 `exit: cut` 压过 → cut | 34 |
| chapter→dates | `time-jump` → dip 21 帧 | 手写 dip 2 s 被 `chapter` 86 帧的 40% 截到 34 帧 | 34 |

- 同一进度：每个交界上一场 `transitionOut` 与下一场 `transitionIn` 的类型、帧数、意图相同，且 `tail + lead = frames`（全部 4 个副本 × 4 交界成立）。中点静帧见转场对照格（dip 中点为全黑，符合设计）。
- 不移动声音与字幕：`noenter`↔`intents` 的 `totalFrames`、旁白、字幕、音乐、SFX、各场 `from`/时长/行/cue 完全一致；`P0`↔`noenter` 也一致。
- SFX 的两个细节（照实记录，非回归）：
  - 意图不改 SFX 是设计（[`compile.mjs`](../../cli/lib/timeline/compile.mjs) 用不含意图的交界排声音）。因此 `intents` 里 wipe 从 15 帧起（lead 7，23.167 s 开始），swish 仍在 23.007 s，提前量由 P0 的 0.06 s 变为 0.16 s，是否听得出脱节需人耳判断。
  - `precedence` 的 SFX 少了这一个 swish：作者把该交界改成 cut，cut 不配转场声（`transitionSfx` 对 cut 返回空）。这是手写转场的结果，不是意图移动了声音。

### 回归

C3 没改代码；已有覆盖：[timeline](../../tests/timeline.test.mjs)（四种意图、同一进度、40% 上限、enter/exit 优先、旁白/字幕/SFX 不动）、[library](../../tests/library.test.mjs)（单卡长读报警、reveal+短卡无节奏警告）。

### 仍需人工

连续播放判断“短卡不滞留、画面连续、wipe 前 swish 是否脱节、through/dip 是否与事实无关的装饰”未做，**未**有人连续观看；按 [E3](../master-dev-plan.md) 处理，故 C3 勾选项保持未勾。只验证了 16:9。
