# Phase E｜冻结 P0 出片、机械 QC 与测试覆盖

验证基于 `main` 的 `f92ac90`。在仓库外恢复 [Phase A 冻结清单](phase-a-baseline/frozen-inputs.json) 的 **41/41** 个附件，逐项校对 SHA-256 与字节数；解包 780 个 JPEG，序列摘要 `c7623918cbbc68641fcc9bd7b8a9a761c3a049e857715f4a751ce42d440cbe72`。原件保留，执行使用独立副本，不提交媒体。Node 24.22.3、Remotion 4.0.541、系统 FFmpeg 4.4.2 和 Noto CJK；Postman 和 P0 竖版分别使用 [Phase A 对应的字体配置](phase-a-baseline/README.md)。

实测的审批操作只向本地测试副本写入签核状态，以验证门禁。**没有连续看片、听音、人工接受告警、审核成片或授权发布。** E3、B5、C2/C3 的连续观看/试听仍未覆盖。

## E1｜模式与缓存

这里的模式按 [CLI 合同](production-modes-design.md#3-出片策略合同) 是 `draft`、`preview`、`release`，不是内容管线（本工程为 `documentary`）。任务摘要里的 `free/balanced/best` 不是当前 CLI 的模式；`free-only/standard` 是独立的准备费用策略，不是三档画质。

先按 [Phase A](phase-a-baseline/README.md) 恢复冻结副本；在试验副本移走原 `out/` 和 `plan/review.json`，以免原成片/报告混入本轮。在副本目录，`ov` 表示 `node "$REPO/cli/onevideo.mjs"`。真实生产试验没有注入可用的服务凭证，`curl` 和 `ssh` 用会记录尝试后退出的本地守卫替代；预算试验只提供无法使用的假密钥。浏览器回归的请求阻断仅用于回归夹具，不推断生产全进程隔离。

| 操作 | 实测结果 |
| --- | --- |
| `ov build --mode <mode> --plan --json`，三种模式各一次 | JSON v1，独立的 `pipeline=documentary`、`runtime=remotion`；draft/preview 为 `free-only`，release 为 `standard`。三个计划均跳过 publish。整棵工程文件的路径＋SHA-256 清单前后相同（清单 SHA-256：`b07d08fa7df1b05c77c7359dd9148860759dcce7a30e082dca444471228a1411`）。对 `free`、`balanced`、`best` 各执行只读计划均明确拒绝。 |
| 在本地执行 `ov approve proposal`、`ov approve script`、`ov approve storyboard`；再执行 `ov build --mode draft --concurrency 1` | `out/versions/v1-draft.mp4`，独立草稿别名；960×540、30 fps、1191 帧；没有主片、预览签核或成片 QC。 |
| `ov build --mode preview --concurrency 1` | 5 个场景各 2 张静帧、1 张联系表和对比度报告；预览关联时间线 `d5a4d1998e2103c1`，没有主片或成片 QC。 |
| 未签核运行 release；本地记录 `ov approve preview` 后再运行 preview | 未签核 release 只复用现有预览；有签核的 preview 报 `reusing current preview: already approved`。两次均没有重写预览，后者也没有重写 `state.json`。 |
| 仅在联系表后追加字节使审批过期，再运行 release | 重做预览，停在预览阶段；不重写 `state.json`，无主片或成片 QC。测试用签核从 `6ae2f3abb33d9192` 更新为 `e8c45bbfc21761a7` 需要再次显式执行 `ov approve preview`。 |
| 当前预览签核后执行 `ov build --mode release --concurrency 1` | 退出 0，才生成 `out/versions/v2.mp4`、主片别名和 `plan/review.json`，自动跑机械 QC。草稿和主片版本记录共用时间线 `1c1a830503d1` 和音轨快照，签核文件未重写。没有发布目录/清单，也没有 curl 或 ssh 尝试。 |
| 临时移走一条原始语音缓存；运行 draft | 退出 1：`narration mango/s3-pro (1 missing or forced clips): paid cost is blocked in draft`；没有占位或草稿产物。恢复该 WAV 后成功。 |
| 同一缺件，`cost.budgetUsd=0`，`cost.ratesUsd["tts/s3-pro"]=0.1`，配置假 worker，运行 draft `--allow-paid` | 退出 1：`project cost ledger is local; running here`；`tts/s3-pro ($0.1) exceeds the remaining project budget ($0)`。没有 ssh 或 curl 尝试。运行时锁不匹配由 [orchestration](../tests/orchestration.test.mjs) 的 CLI 夹具覆盖。 |
| `ov render --frames 205-220 --concurrency 1` 两次 | 两个独立的 `v1-part.mp4` / `v2-part.mp4` 版本、1920×1080、30 fps、各 16 帧；解码视频逐帧 MD5 一致，MP4 SHA-256 均为 `f461e4919b6c607e1d4b9d7cdac8ed14439fa65765d5c29667aa6f5604e5c74c`。版本日志的时间线均为 `1c1a830503d1`，帧范围及音轨快照范围均为 `[205,220]`；原主片字节未变。 |

P0 使用冻结的 TTS WAV 和转写，无需合成；整个 `public/audio` 与 `public/assets`、`plan/timings.json` 和 `plan/timeline.json` 与原件内容一致。程序化 BGM 按既有流程在本地确定性重算（输出 SHA-256 仍为 `7e87ff79dec2ca351f1ab54335e6621753535766091e048de99d0335f306a91e`），不能把同哈希写成未重算。可选深度工具未安装（`python not found at /opt/onevideo-py/bin/python`），这次走现有的渲染默认值，不包含深度推理。

## E2｜机械证据

检查分为 `ov validate --need-timings`、`ov preview`、`ov qc`（release 内同一 QC 入口）。原有 [阈值](qc-thresholds.md) 未修改。诊断用另一个副本注入坏例，不自动修复分镜或音轨。机器报告见 [QC 摘录](phase-e-qc.json)。

| 检查 | 实测证据 |
| --- | --- |
| `validate --need-timings --json`：schema、来源/数字、节奏与布局 | 0 错误，3 告警：`bootprint` 语速 6.3/s、`dates` 34.067–39.7 秒无新的视觉事件、全片素材密度 3.0/min。slideshow 风险均分 1.2/5；[gates 负例](../tests/gates.test.mjs) 保持 **≥4** 阻断。 |
| 故意在 opening 加无来源数字 `98765` 后只跑 validate | 退出 1：`facts` 指向 opening 的无来源数字，`timings` 指向该场旁白已变；诊断前后分镜及旁白 WAV 的 SHA-256 相同。 |
| `preview` 的实测证据 | `out/qc/contrast.json`：20 个取样帧（包括供联系表使用的帧）、22 个已测窗口、0 条 finding。执行普通字 4.5:1、大字 3:1；本片最差取样为 opening 大字在帧 38 的 4.409:1。每场限补 4 帧；本片没有超预算窗口，不代表未采样的过渡和素材内嵌文字通过。[contrast 夹具](../tests/contrast.test.mjs) 单独检查超预算/`no_stable_frame`/`missing_caption` 及失败证据。 |
| 故意把副本主题 `bg/bgAlt/text/muted/accent/accent2` 设为同一 `#222222` 后只跑 preview | 退出 1、没有生成可审批的 `plan/preview.json`；`dates` 帧 1038（34.60 秒）字幕 1.24:1 < 3:1，证据 `out/preview/sample-1038.jpg` 和 `out/preview/findings/contrast-f1038-34.png`；分镜及旁白 WAV 的 SHA-256 未变。 |
| release 调用成片 QC | **机械 PASS**：H.264/AAC、1920×1080、30 fps、1191 帧、39.70 秒、−16.0 LUFS、−4.0 dBTP、无旁白或混音掉句、无黑段或冻结，静止取样率 38%（阈值 45%）。以 2 fps 抽样，留 5 个场景审阅帧；`sound-direction-listening` 明确为 `not_checked`。 |
| `ov qc --video v2`（局部版） | 只检查 6.833 秒起的 0.53 秒；报告 `out/qc/v2/review.json` 标记 timelineMatches，时长通过，响度 −11.8 LUFS 失败。不是主片审查，不替代整片 QC。 |
| 受控黑段：8 fps、4 秒 H.264/AAC 夹具，`sample` 场在帧 [8,16)（1–2 秒）整帧黑 | `qc` 无 overlay sidecar：WARN、退出 0；为无遮盖夹具记录空 overlay boxes 后：同一 MP4 与时间线，FAIL、退出 1。两次均链接 `out/versions/v1.mp4`，明确 `sample`、文件/时间线帧 8，保存 `out/qc/findings/black-frames-1-f{8,11,15}.jpg`。没有改亮度 <10 或持续 >0.6 秒的阈值。 |

黑段夹具用 FFmpeg `testsrc2=s=64x36:r=8:d=4` + `sine=f=440:r=48000:d=4`，在 `gte(n,8)*lt(n,16)` 时加全屏不透明黑色，测试音增益 6 dB。视频字节 SHA-256：`5ec7fc7b0214c81095c264eb4f441ddde2dd9aef98dc0905bb9bd1d9c5b71442`；实测 −15.8 LUFS、−12.0 dBTP，不让响度混淆黑段结论。

主片 QC 的 `timelineMatches=true`。主片别名与 `out/versions/v2.mp4` SHA-256 同为 `0002ccc524b87b05e4433b41821e806cd739e6f5c14ae837b9ebd64fced23fb9`；时间线 SHA-256 为 `e7ab1909d68b25c13797ee215472e6da5f38a572705661c2e000ed639fbd2def`；音轨快照 `plan/audio/snapshots/<sha256>.json` 的 SHA-256 为 `ecb45a5249bfde05b5fd2201a60368d72333d0e4b8a8b24c6bbefe533262cf87`，关联帧范围 `[0,1190]`。不把技术通过或这些采样帧当作 E3 人审。

## E4｜条件覆盖

每个候选版本记录下列实际命令及覆盖状态；没有满足前置条件的项目不能记为通过。默认测试绿不等于像素回归、真实生成或完整看片。模板依赖测试仅允许在本地缺依赖时跳过；GitHub Actions 的两个相关 job 安装模板依赖，缺依赖时对应断言应执行并失败。显式启用可选套件后，路径、依赖或断言无效均失败，不退回跳过。

| 用例 | 条件与缺测原因 | Phase E 本地覆盖 |
| --- | --- | --- |
| [render-regression](../tests/render-regression.test.mjs)：源码 lint | 模板的 `@babel/parser`；本地缺失提示 `npm run setup` | 常规套件 |
| 同上：match-cut、Postman | `ONEVIDEO_RENDER_REGRESSION=1`、Remotion、Chromium、Noto CJK；未启用时两例明确跳过。CI 的 `render-example` job 启用 | 单独开启；夹具外部图片 URL 被阻止 |
| 同上：P0 竖版 | `ONEVIDEO_P0_ROOT` 指向复原的冻结工程，须本地签好 proposal/script/storyboard；无路径则跳过 | 单独开启；三个固定帧和叠层检查，不是完整竖版影片 |
| [music-library](../tests/music-library.test.mjs)：MusicGen PCM16 | `ONEVIDEO_MUSICGEN_PYTHON` 指向装有 NumPy 的 Python；未设置则跳过 | 单独以系统 Python 启用；只测 PCM16 削峰和旧版编码，不运行模型生成 |
| [geo](../tests/geo.test.mjs) | `world-atlas`（centroids 并使用 `d3-geo` 和 `topojson-client`）、`d3-geo`（地图投影）；本地缺模板依赖则跳过 2 例 | 常规套件 |
| [generate](../tests/generate.test.mjs) | 模板 Remotion CLI 及内置 FFmpeg；本地缺依赖则跳过 5 例（生成、联系表、检查和路径）；生成传输使用本地夹具 | 常规套件；不含真实远端生成 |
| [orchestration](../tests/orchestration.test.mjs) | Remotion CLI、FFmpeg、Chromium；本地缺模板依赖则跳过构建集成夹具 | 常规套件，另有 E1 的真实 P0 缓存渲染 |
| [probe](../tests/probe.test.mjs) | Remotion CLI、FFmpeg、Chromium；本地缺模板依赖则跳过 4 个真实画面探针 | 常规套件 |
| [qc](../tests/qc.test.mjs)：POSIX 文件名 | 字面反斜杠需要 POSIX 文件名语义，Windows 将其解释为路径分隔符 | Linux 常规套件 |
| 人工观看／试听、真实付费合成或图像生成 | 不是自动化测试 | 未覆盖 |

附加命令及实际结果（从仓库根运行）：

- `GITHUB_ACTIONS=true npm test`（Postman 字体配置）：741 项，737 通过、0 失败、4 明确跳过（MusicGen PCM16、match-cut、Postman、冻结 P0 竖版，各见下方单独执行）。模板依赖相关用例和 POSIX 文件名均运行。阈值边界、预算/未测字幕窗口、冻结与黑段证据和混音掉句的回归均通过。
- `npm run typecheck`：`cd template && npx tsc -p . --noEmit`，退出 0。
- `ONEVIDEO_RENDER_REGRESSION=1 node --test --test-name-pattern 'match-cut media|Postman keyframes' tests/render-regression.test.mjs`（Postman 字体配置）：2 通过，0 失败；frame 22 45.70 dB、472 46.81 dB、竖幅测试夹具 frame 15 全图和局部均 ∞ dB；38 dB 下限未改。
- `ONEVIDEO_P0_ROOT="$P0" node --test --test-name-pattern 'p0 documentary' tests/render-regression.test.mjs`（冻结 P0 字体配置）：1 通过，0 失败；frame 366、658、1130 均 ∞ dB，4 个 overlay 记录。
- `ONEVIDEO_MUSICGEN_PYTHON=/usr/bin/python3 node --test --test-name-pattern 'MusicGen PCM16' tests/music-library.test.mjs`（NumPy 2.2.6）：1 通过，0 失败。
