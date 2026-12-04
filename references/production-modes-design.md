# 出片模式 v2：开发设计

范围：只改出片编排。保留内容管线、运行时、出片策略三个独立维度；不改字幕断句、主题与画面风格、声音算法、QC 规则，不加新渲染引擎，不启动自动审片迭代。

## 1. 参考项目与取舍

**OpenMontage 是主参考。** [架构：Pipeline Manifests](https://github.com/OpenMontageInc/OpenMontage/blob/main/docs/ARCHITECTURE.md#pipeline-manifests) 的 YAML 将阶段、导演 skill、工具清单、产物、检查点和人审默认值写成可读合同；[loader](https://github.com/OpenMontageInc/OpenMontage/blob/main/lib/pipeline_loader.py) 校验 manifest、按条件解析阶段；[checkpoint](https://github.com/OpenMontageInc/OpenMontage/blob/main/lib/checkpoint.py) 在推进状态时校验前序产物和审批，失败仍可留痕。借鉴声明式阶段与显式停点，不照搬 Agent 控制面、执行型 YAML 或另起审批状态库。[video_compose](https://github.com/OpenMontageInc/OpenMontage/blob/main/tools/video/video_compose.py) 将提案锁定的 `render_runtime` 传到执行（Remotion / HyperFrames / FFmpeg），不可用就阻断；`composition_mode=atelier` 只表示手工定制创作，不是渲染器或质量档。OneVideo 继续锁 Remotion，不把主题或定制创作选项塞进出片模式。[cost_tracker](https://github.com/OpenMontageInc/OpenMontage/blob/main/tools/cost_tracker.py) 的预留、审批和结算留在已有账本，不由阶段配置替代。

| 调研项目 | 源码中的对应机制 → 本轮借鉴 |
| --- | --- |
| HyperFrames | [render.ts](https://github.com/heygen-com/hyperframes/blob/main/packages/cli/src/commands/render.ts) 的 `quality` 有 `draft/looks/delivery`，与帧率、格式、帧缓存分别配置。借鉴可解释的输出预设，不把质量档当成审批或预算策略。 |
| MoneyPrinterTurbo | [task.py](https://github.com/harry0703/MoneyPrinterTurbo/blob/main/app/services/task.py) 可复用已生成的配音预览；[render_backend.py](https://github.com/harry0703/MoneyPrinterTurbo/blob/main/app/services/render_backend.py) 用 `RenderBackend` 隔离合成调用。借鉴复用与后端边界，不按模式复制任务实现。 |
| Remotion | [render.ts](https://github.com/remotion-dev/remotion/blob/main/packages/cli/src/render-flows/render.ts) 把合成、帧范围、JPEG 质量和缓存作为独立输入。继续用同一 timeline，草稿只变输出参数，不改时间基准。 |
| Motion Canvas / Revideo（调研合并为一项） | Motion Canvas [Renderer.ts](https://github.com/motion-canvas/motion-canvas/blob/main/packages/core/src/app/Renderer.ts) 从渲染设置解析区间并配置 exporter；Revideo [README](https://github.com/midrender/revideo/blob/main/README.md#features) 同一工程供浏览器 Player 与无头 `renderVideo()` 使用。借鉴同源预览与交付、区间归渲染层，不另建预览时间线。 |
| VideoLingo | [core/pipeline.py](https://github.com/Huanshere/VideoLingo/blob/main/core/pipeline.py#L148) 的 `get_steps` 按转录、字幕、配音、全部组合阶段及完成标记。借鉴明确的停点，不重新实现各阶段。 |
| ShortGPT | [content_short_engine.py](https://github.com/RayVentura/ShortGPT/blob/master/shortGPT/engine/content_short_engine.py) 先构造 `EditingStep`，[CoreEditingEngine](https://github.com/RayVentura/ShortGPT/blob/master/shortGPT/editing_framework/core_editing_engine.py) 再解释执行。借鉴数据描述和执行器分离；出片策略不进入剪辑内容。 |
| Editly | [src/index.ts](https://github.com/mifi/editly/blob/master/src/index.ts) 的 `fast` 降低输出尺寸/FPS、使用更快编码 preset，仍消费同一 `clips/layers`。借鉴草稿输出隔离；OneVideo 保留 FPS、只沿用现有半分辨率和编码设置。 |

## 2. OneVideo 已有能力与缺口

- [PR #73](https://github.com/dengyie/one-video/pull/73) 已有 `draft/preview/release`、[Remotion 锁](../cli/lib/core/production.mjs)、[能力注册表](../cli/lib/core/providers.mjs) 与 [预算账本](../cli/lib/core/costs.mjs)。`pipelines/*.json` 定义内容阶段；[state.mjs](../cli/lib/core/state.mjs) 记录产物审批与过期；不另做一套。
- [build](../cli/commands/render.mjs) 在分流前一律跑旁白→音乐→素材→时间线。当前模式只决定最终产物，无法事先看到分支/阻断，草稿和预览也可能产生付费准备。预算是项目级可选策略，不是本次运行的花费权限；不能拿「没有报价」当成免费。
- 渲染/预览还有媒体准备入口；只在 `build` 顶层跳过命令不能保证不花费。worker 分派早于 CLI 命令执行，且账本是单机事实来源；策略必须覆盖间接调用和分派。

## 3. 出片策略合同

`pipeline` 仍选 `data-explainer/documentary/graphics/promo/shorts` 内容模板；`productionMode` 选下面的内置 profile；`renderRuntime` 独立锁定。内容模板不复制成模式变体，也不允许在项目 JSON 中自定义阶段命令。

| Profile | 旁白 / 音乐 / 素材准备 | 时间线与预览 | 成片 / QC / 发布 |
| --- | --- | --- | --- |
| `draft` | 复用有效缓存；缺件仅允许明确免费的本地、远端或合法素材路径；没有可用路径就报阻断，不伪造占位。 | 用正式时间线编译和现有输入校验；不要求预览签核。 | 现有半分辨率草稿 MP4，独立版本/别名；不跑成片 QC、不发布。 |
| `preview` | 同 draft；可复用同一内容产物。 | 生成或复用全片预览图及预览报告，无论已有签核与否都停在此；不自动签核。 | 不产 MP4、不跑成片 QC、不发布。 |
| `release`（默认） | 保持现有项目准备策略；配置预算时每次付费尝试仍需预留，已有账本但缺策略仍拒绝付费。 | 编译后按当前产物检查预览签核；未签则复用已有完整预览并停下，缺失或过期则重做预览并停下。 | 签核有效才出全规格主片，调用现有 QC；发布仍是独立命令且须现有签核。 |

- **CLI / schema：** 保持 `init/build --mode`、`build --draft` 与冲突检查，优先级为显式参数 > 项目设置 > `release`；项目 schema 不新增持久化选项。提议 `build --plan [--mode …] [--json]`：只读输出版本化计划（`version, pipeline, mode, runtime, spendPolicy, stages[{id, action, reason}]`）；`action` 为 `run/reuse/skip/blocked/conditional`。预览门禁依赖本次尚未生成的产物时显示条件分支；不锁运行时、不下发 worker、不探测付费服务。提议 `build --allow-paid` 仅给 draft/preview 显式恢复原准备行为，不改产物、审批或预算；旧草稿可用此开关迁移，独立命令行为不变。
- **执行 / 成本：** 在 `cli/lib/core/production.mjs` 解析有限 profile 和逻辑阶段 ID；`build` 使用同一解析器执行，在准备后重新读审批状态。通过进程内 run context 将 `free-only/standard` 传给既有领域入口，不用全局环境变量或临时修改项目配置。先查有效缓存，再用 adapter 的能力与费用类别（明确免费、付费、未知）筛选，且在真正外呼前再次执行策略；免费模式下未知或付费均拒绝，标准模式仍走相应账本规则。按现有 Fish 免费/显式付费、配置的 Qwen3 回退与整片同声约束执行；无免费候选报告阶段、缺件和恢复方法。没有可靠分类的准备路径先阻断而不是绕过限制。第一版 `--plan` 与受限模式在分派前留本机；标准运行沿用账本 worker 限制。
- **模块边界：** 编排只消费领域产物与状态：旁白 timings、音轨 manifest、素材索引/文件、编译后的 timeline、预览和 QC 报告。字幕/主题只由原编译器读取，音频域仍负责合成与混音，渲染器只收 timeline、输出参数及现有音频合同，QC 仍绑定当前成片和时间线。模式切换不改内容哈希、不重置签核；若产物因实际内容变化而更新，用现有失效规则。中途停止后复用已完成且仍有效的产物；不按文件存在就跳过校验，不承诺逐阶段事务式续跑。

免费模式可复用已下载的音乐库曲目（项目或本地共享缓存），不下载价目不明的音乐 URL。素材保留受认可许可的 URL 和已知免费图库；不调用 AI 生成、网页截图或用于挑选片段的视觉模型，长素材沿用本地裁剪回退。预览复用依据当前时间线哈希以及报告列出的图像是否还在；复用不重写已签核的报告。要强制重做图像可显式运行 `onevideo preview`。

## 4. 实施顺序与验收

1. **先落只读合同：** 将三种当前行为变为可测试的 profile；接 `build --plan` / JSON，验证五种内容管线、默认值、CLI 覆盖、冲突与运行时不匹配。先不改变实际执行。
2. **再接成本与执行：** 给编排调用及间接准备路径传递策略，验证缓存优先、免费回退、未知费用阻断、显式允许付费仍受预算限制，运行计划不写文件、无网络请求且不进 worker。用现有 `orchestration/generate/fish` 测试组和本地假 adapter/relay 断言实际提交次数。
3. **最后验证停点和复用：** fixture 覆盖 draft→preview→release（未签、已签、输入变化导致签核过期、QC 失败），确认只有获批 release 写主片、无模式自动发布；用 `state/architecture` 组验证审批和边界。实施 PR 跑 `npm test`、`npm run typecheck`，用同一 fixture 做一次草稿/预览/正片 smoke，核对产物、分辨率和帧数，不做视觉迭代。
