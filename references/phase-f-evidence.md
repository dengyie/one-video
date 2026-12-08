# Phase F｜发布门禁、许可追溯与隔离交付演练

验证基于 `origin/main` `6ac9576`。在仓库外 `/tmp/ov-phase-f-p0` 恢复冻结清单 `~/memory/user_28869e/files/p0-documentary/media.json` 的 **41/41** 个附件，逐项校对 SHA-256 与字节数；解包 `out/baseline/launch-film-frames.tar` 的 780 张 JPEG（序列摘要 `b0aa240d97c1b92499e0268789a3b88bd761f61dd4d5793bdda066464c195648`）。所有演练均在仓库外隔离目录执行，未提交大文件，未调用付费接口，未上传 MangoDrive，未启用发布 timer，未做真实平台投稿。

演练中的 `approve review` 仅用于本地隔离副本触发发布链路测试，**不代表人工连续看片、试听、审阅签核或公开发布许可**。E3、B5、C2/C3、D3 的人工观看/试听及 F2 未知旁白权利清关仍未完成。

## F1｜双画幅审阅与出包门禁

### 代码改动

- [`cli/lib/core/qc-bounds.mjs`](../cli/lib/core/qc-bounds.mjs)：QC bounds sidecar 新增可选 `timeline` SHA-256 字段，供变体 QC 绑定对应画幅的时间线。
- [`cli/lib/core/state.mjs`](../cli/lib/core/state.mjs)：新增 `aspectReviewPath`、`aspectTimelinePath`、`aspectVideoPath`、`aspectReviewSubject`、`aspectReviewOutdated`、`aspectReviewStatus`、`approveAspectReview`。主片继续使用 `plan/review.json` 与 `state.stages.review`（旧 `state.json` 兼容）；各额外画幅独立写入 `plan/review.<aspect>.json` 与 `state.formats[aspect].review`，绑定变体 MP4 SHA-256、变体时间线 SHA-256 与主时间线 SHA-256。
- [`cli/commands/render.mjs`](../cli/commands/render.mjs)、[`cli/commands/plan.mjs`](../cli/commands/plan.mjs)、[`cli/onevideo.mjs`](../cli/onevideo.mjs)、[`stages/publish.md`](../stages/publish.md)：新增 `onevideo qc --aspect <aspect>` 与 `onevideo approve review --aspect <aspect>`；`onevideo publish` 改为严格校验每个请求发布的变体已存在、已通过该画幅 QC、已完成该画幅人工签核且 MP4 与时间线哈希未漂移，不再代为重渲染未审变体；`plan/publish.json` 记录各变体的 `sha256`、分辨率、`timelineSha256`、`review` 路径及 SRT/VTT 路径与哈希；`--web-only` 继续仅对已核验主片字节补编码。

### 自动化验证

| 套件 | 覆盖内容 | 结果 |
| --- | --- | --- |
| [`tests/state.test.mjs`](../tests/state.test.mjs) | 变体 `pending` → `failed` → `timelineMatches=false` → `awaiting-approval` → `approved`；`state.formats[aspect].review` 与旧 `state.stages.review` 共存；篡改变体 MP4、变体时间线或主时间线均使审批失效 | PASS |
| [`tests/publish.test.mjs`](../tests/publish.test.mjs) | 主片未签核阻断；请求未渲染/未 QC/QC 失败/未签核的 9:16 变体均阻断且不代为重渲染；独立签核后产出独立 SRT/VTT 与完整 `plan/publish.json` 哈希；篡改变体时间线或变体 MP4 阻断；`--web-only` 拒绝主片字节变动与缺 `videoSha256` 的旧 `publish.json` | PASS |
| [`tests/publish-web.test.mjs`](../tests/publish-web.test.mjs) | Web 分档梯队、码率/关键帧参数、仅补编码缺失或过期分档 | PASS |

**未完成项**：尚未对真实 9:16 渲染成片执行人工逐帧看片与完整播放（依赖 E3 / D3），故 `master-dev-plan.md` 中 F1 主项保持未勾。

## F2｜逐项许可与 provenance 审计

以冻结 P0 实际播放时间线 `plan/timeline.json` 与 `plan/audio/main.json` 为准（而非候选表），逐项核对实际用料：

| 类别 | 实际播放资产 | 来源 / 制作方 / 日期 | 许可与商用/再分发状态 | 实际文件 SHA-256 |
| --- | --- | --- | --- | --- |
| 视觉（视频） | `public/assets/launch-film.mp4`（780 帧） | NASA/Kennedy Space Center · Wikimedia Commons `Apollo_11_launch,_video_of_engines_at_500_fps_(camera_E-8).ogv` · 抓取 `2026-12-06T14:11:06.996Z` | Public domain；可商用、可再分发 | `61f33c3b5c4f973d7c36c07232c1e2f90e846b5c4b14141380fd6d3237d7fd62` |
| 视觉（照片） | `public/assets/bootprint-photo.jpg` | NASA · `images.nasa.gov/details/as11-40-5877` · 抓取 `2026-12-06T14:10:05.520Z` | Public domain；可商用、可再分发 | `35bf3fb0d100a25e49d97f43a5985b6d2e4c7c9375e78440284c032e4214b6dc` |
| 旁白（5 段） | `public/audio/{opening,launch,bootprint,chapter,dates}.wav` | provider `mango`（`https://api.mangoqwq.com/v1`）、`model=s3-pro`、`voiceId=048222d36be842f199ec8ac71993dce4`（均带 `requestFingerprint`） | **未知（UNKNOWN）**：仓库与工程未记录第三方 relay 服务条款及该音色/真人商用与公开发布授权，**阻断真实公开发布** | `opening`: `b5799eb8efff0c3c...`<br>`launch`: `0e55fc4113cbb7c7...`<br>`bootprint`: `1af501e511a393f0...`<br>`chapter`: `0a95c4ea3c75dda4...`<br>`dates`: `37d35973e4831bc6...` |
| 配乐 | `public/music/bgm.wav` | `OneVideo 程序化合成`（`configuredProvider=procedural`、`preset=documentary`，无外部模型权重） | 工程自有程序合成；未附独立 provenance sidecar（`plan/audio/main.json` 记 `kind: "unknown"`） | `7e87ff79dec2ca351f1ab54335e6621753535766091e048de99d0335f306a91e` |
| 音效 | `public/sfx/swish.wav` | 曲库精确匹配 `swish-03` · `kenney:rpg-audio`（`Audio/drawKnife1.ogg`）· 署名 `Kenney` | CC0；`commercial_ok: true`、`redistributable: true` | `f43d5cd431c6672e507c6b35e2bf0afcda4d7f9d7a2cf1636e40e539efd7845d` |
| AI 视觉 / 音乐 | P0 纪录片：0 项；[`examples/mixed-source/plan/assets.json`](../examples/mixed-source/plan/assets.json)：1 项声明生成图 `horizon` | `horizon` 仅在模板声明提示词，未调用远端生图 | [`cli/lib/publish/kit.mjs`](../cli/lib/publish/kit.mjs) 不将 AI 生成资产写入简介，改为输出平台 AI 内容披露提醒；[`references/licensing.md`](licensing.md) 明确区分 MusicGen 权重许可与成片授权，NC 仅限非商私用 | N/A |

- **授权门禁负例验证**：对 [`assetsGate`](../cli/lib/review/gates-plan.mjs) 实测 `CC BY-NC 4.0`、`CC BY-ND 4.0`、`unknown`、空许可及缺作者/来源的 `CC BY 4.0`，5 项全部报 `error`（`gate: "licensing"`）。
- **一致性核对**：冻结 P0 发布演练产出的 `out/publish/description.txt` 仅列出上述 2 项实际播放视觉素材、3 条 NASA 事实来源与 `背景音乐：OneVideo 程序化合成`，与 `plan/timeline.json` 和 `plan/audio/main.json` 一致，未混入未用素材。
- **阻断结论**：因 `mango` TTS 音色/商用授权状态为 **UNKNOWN**，F2 主项保持未勾，禁止将当前 P0 成片用于真实公开发布，需 mango 核实服务与音色授权后再放行。

## F3｜隔离交付、归档恢复与交接演练

在 `/tmp/ov-phase-f-drill`（冻结 P0 副本，恢复同字节 `out/versions/v1.mp4`）与本地内存假 Drive 间完成离线演练：

1. **发布包与 Web 分档**：执行 `onevideo publish` 与 `onevideo publish --web-only`，基于主片 `out/versions/v1.mp4`（SHA-256 `d95b589f305c533a244d4002cb708c3f3b3adbd24afe29588ad8268e6aeae3c4`）生成：
   - `out/publish/captions.srt`（`dbaa13e553e18bc4ef1c3c0fc11c86c99cd595230d26044b27653dc64cd2482b`）
   - `out/publish/captions.vtt`（`b66822f1c06f774d7c0990a95bb454ca4a415f332bb178c80dacf334793e0587`）
   - `out/publish/chapters.txt`（2 章，按规则输出 `only 2 chapter(s); platforms need ≥3 for chapter markers` 告警）
   - `out/publish/poster.jpg`（`43c1fbe7af9ff5babb00f0d1b8e16525da06543fd8a92f06f493225cb4494467`）
   - `out/publish/description.txt`
   - `out/publish/web-{1080p,720p,480p}.mp4` 及其 `.source` 哈希印记
2. **归档与恢复**：对演练副本运行 `archiveProject(..., { stems: true })` 上传 44 个持久文件 + 5 个可选分轨文件（`out/versions/v1.mp4.stems/{master,music,sfx,voice}.wav`、`stems.json`），经回读哈希校验。核对结果：
   - `public/music/` 与 `public/sfx/` **均被排除**（`remoteMusicOrSfx: []`），未将本地授权音素材随工程误发。
   - `restoreProject` 恢复至 `/tmp/ov-phase-f-restored` 后，`v1.mp4`、`captions.srt`、`captions.vtt`、`poster.jpg` SHA-256 与原件 100% 一致，`public/music/bgm.wav` 与 `public/sfx/swish.wav` 不存在于恢复目录，`out/versions/v1.mp4.stems/` 完整取回。
3. **交接文档与失败路径夹具**：
   - `onevideo handoff` 生成并归档/恢复 `plan/handoff.md`，记录锁定项与后续待办。
   - 自动化失败路径夹具全部通过：[`tests/archive.test.mjs`](../tests/archive.test.mjs)、[`tests/handoff.test.mjs`](../tests/handoff.test.mjs)、[`tests/web-sync.test.mjs`](../tests/web-sync.test.mjs)、[`tests/web-worker.test.mjs`](../tests/web-worker.test.mjs)（24/24 PASS），确认历史版本可取回、回读损坏被拒绝、Web 仅服务 `published/` 已发布版本且未列出质量不签发链接。

## 接手清单（供 mango 决策）

- **已锁定**：冻结 P0 主片与 41 个输入文件 SHA-256；每画幅独立 QC 与 `state.formats[aspect].review` 签核门禁；本地隔离发布包、Web 分档、归档/恢复与仅发布目录暴露链路。
- **未完成（阻断真实发布）**：
  1. 人工完整观看与试听（E3、B5、C2/C3 连续观看、D3 手机全屏试播、F1 真实 9:16 变体人审）。
  2. F2 旁白权利清关（`mango` relay `s3-pro` 音色 `048222d36be842f199ec8ac71993dce4` 商用与公开发布授权）。
  3. 真实 MangoDrive 归档、发布 timer 与第三方平台投稿（均未执行，待上述两项完成并获 mango 明确批准）。
- **审核人**：自动化代码/夹具验证由 Devin 完成；人工审片与发布决策待 mango（`dengyie`）。
