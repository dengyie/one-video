# 字幕模块 V2 开发设计

## 现状与问题

PR #70 已实现中英语义断行、数字保护、主体避让、可选词时间、读速补偿和卡拉 OK 高亮。默认通过 `voiceTake.speechPauses` 向字幕编译提供 WAV 的实测停顿；默认词时间仍是插值估算，不是 ASR 的实测结果。字幕行也是合成或暂停对齐的单位，不能为了换视觉风格而重新切 TTS 输入。上一轮实录中，横、竖版词起点平均绝对误差分别是 69、56 ms，最大 164、142 ms；不把量测样本当作全语言的精度保证。

现有 `line/karaoke/kinetic` 都以整行展示。较长行在小屏占据视线、快速旁白的焦点不够明确；卡拉 OK 从左到右累计染色，没有区分「当前词」与「已读词」。V2 增加独立可选的短词卡，保留默认样式。

## 源码对照与取舍

| 参考源码（固定到调研时的提交） | 已核对的实现与借鉴 |
| --- | --- |
| Remotion [caption.ts](https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/captions/src/caption.ts)、[create-tiktok-style-captions.ts](https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/captions/src/create-tiktok-style-captions.ts)、[parse-srt.ts](https://github.com/remotion-dev/remotion/blob/ea1f5edfd1ed73817bf49fedf64eba0e7b9e8b40/packages/captions/src/parse-srt.ts) | 毫秒 token → 有限时长页面；可按时长、暂停、显式断点分页。默认时间分页以 token 前置空格作为边界，不适合无空格中文；我们从分词数据组页，并按视觉宽度及标点约束，不引入依赖，也不伪造 confidence。SRT 的行时间不能用作对齐词时间。 |
| VideoLingo [语义断句](https://github.com/Huanshere/VideoLingo/blob/d2d5a046d97526ae4950294cc5663ad520b22f52/core/_3_2_split_meaning.py)、[字幕宽度校验及拆分](https://github.com/Huanshere/VideoLingo/blob/d2d5a046d97526ae4950294cc5663ad520b22f52/core/_5_split_sub.py)、[WhisperX](https://github.com/Huanshere/VideoLingo/blob/d2d5a046d97526ae4950294cc5663ad520b22f52/core/asr_backend/whisperX_local.py) | 语义拆分失败降级、宽度超限才拆、对齐与展示分离。复用既有文字宽度和受保护词边界；不引入 LLM 断句或生产运行期强制对齐。 |
| HyperFrames [caption-skin.html](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/skills/hyperframes/assets/frame-presets/capsule/caption-skin.html)、[authoring.md](https://github.com/heygen-com/hyperframes/blob/6f130ed9cbccab39731990815cb310b24f3cd8e9/skills/media-use/audio/references/captions/authoring.md) | 区分将读、当前、已读；当前词的底色和阴影不改变几何尺寸。借鉴状态与小组词数，不移植 GSAP、CSS 预设或另设安全区域；沿用已有遮挡带。 |
| OpenMontage [subtitle_gen.py](https://github.com/OpenMontageInc/OpenMontage/blob/ba0f204eabf9e9e7ecbc7ad2f14a0c4988e39745/tools/subtitle/subtitle_gen.py)；MoneyPrinterTurbo [subtitle.py](https://github.com/harry0703/MoneyPrinterTurbo/blob/5c6f14f370ec2aa606c02ee8e0c38603f81aeced/app/services/subtitle.py)、[subtitle_writer.py](https://github.com/harry0703/MoneyPrinterTurbo/blob/5c6f14f370ec2aa606c02ee8e0c38603f81aeced/app/utils/subtitle_writer.py) | 前者从 segments 统一生成 SRT/VTT/JSON，限制 cue 的字/词数；后者分离转录、脚本匹配、产物写入。本项目的发布字幕继续直接取标准行，不从视觉词卡逆向生成。 |
| Editly [subtitle.ts](https://github.com/mifi/editly/blob/dc46674052eacd15ef6e0f563a58eb378b3804ad/src/sources/subtitle.ts)；ShortGPT [captions.py](https://github.com/RayVentura/ShortGPT/blob/3df4e0f7a422bf7386565d498bf4521a2544c614/shortGPT/editing_utils/captions.py) | Editly 把样式封装成按帧读取的图层，按画幅短边调整字号及留白；ShortGPT 按词时间、词数与长度分块。采用两者的分离方式和长度上限，但不改已有画幅几何，也不靠插入空格拼接中文。 |
| Motion Canvas [scheduling.ts](https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/core/src/flow/scheduling.ts)；Revideo [scheduling.ts](https://github.com/midrender/revideo/blob/b5de67a009a55aa2768a1e178b0446b2479a0b4e/packages/core/src/flow/scheduling.ts) | 调度层提供时间锚点/等待原语，不是自动字幕实现；只借鉴绝对时间驱动，逐帧跳转无需重放状态。 |

## 契约与实现边界

- 配置示例：`"captions": { "style": "word-cards" }`。现有样式和缺省配置输出保持不变。
- 字幕行仍为 `{scene,text,start,end,words?,top?,y?}`。`start/end` 是全片秒数；`words` 是已有全片毫秒数据，保持原样。仅对词卡样式添加可选 `pages: [{text,startMs,endMs,words}]`，边界等于页首/末展示词的起/止时间。相邻页面拼接必须还原原行文字，不合并字幕行或场景。没有合法词时间时不生成页面，播放器退回普通行显示。
- CLI 的 `captions/` 在词时间估算后派生页面。已有语言分词之上保护完整单词、数字组及其单位、成对标点的相邻内容；不拆不可分割的长 token。目标每页最多 5 个展示词，按画幅的原有宽度限制再收紧到横版 16、竖版 10；原 `maxChars` 更小时沿用更小值。实测停顿达到 180 ms 时切页；可在句、短语标点处分开，避免仅因词数提前切出极短页。连续页的切换跟随下一页首词，间隔内不高亮当前词；整行的显示窗口、淡入淡出、主体避让和横竖安全区不变。若单个不可拆 token 偏宽，保留文字，以原有底板宽度策略呈现。
- 渲染层只读 timeline；以播放时间选择页与当前词，当前词底色不加内边距，不改变版式。保留场景禁显、设备字幕槽和已有缩放尺寸。发布 SRT/VTT 仍使用标准行，不读 `pages`；版式门禁仍按完整字幕行保守检查。

词卡先排除行首、行尾及行内的实测停顿，再在同一发声时间轴上匹配锚点并分配词时间，不修改标准行的 `words`。匹配保持原顺序，依次优先保证行内长停顿（≥ 180 ms）的匹配数、全部停顿的匹配数、距估算边界小于 450 ms 的合法标点匹配数，最后选择总距离最小的方案。只有短停顿必须匹配到符合距离限制的合法标点边界。另存可选 `cardSilences: [[startMs, endMs], ...]`（全片毫秒，限于该行）；词区间可能跨越停顿，但该停顿内不高亮，无论是否换页。有效发声毫秒不足时保留普通整行。

## 纪录片字幕版式与作者强调（P2-A）

项目级 `captions.preset` 与动画 `captions.style` 独立，例如 `"captions": { "style": "line", "preset": "documentary-bar" }`：

| 预设 | 底板与锚点 |
| --- | --- |
| `default` | 沿用原有主题/样式底板与默认位置 |
| `documentary-bar` | 高不透明度的深色圆角底板，留出较宽内边距 |
| `clean-lower` | 贴近下方的紧凑底板，较小圆角 |
| `archive-strip` | 更高的深色窄条，直角与紧凑垂直留白 |

可选 `"captions": { "preset": "documentary-bar", "gradient": true }` 把底板改成冷蓝到暖褐的深色横向渐变，顶边加一条 3px 金到青的档案色线；渐变最亮和最暗处沿用实色底板的不透明度，字号、内边距、圆角、锚点和时间都不变，`clean-lower`、`archive-strip` 同样适用，`default` 忽略此项。开启双语时，原文与译文共用这块渐变底板，译文改用暖白 `#e8e0d0`；横竖版均适用。ASS 导出无法画渐变，改用最亮色阶的实色底板并写入降级说明。省略 `gradient` 时不写入时间线，渲染与旧版完全一致。

设备场景优先使用保留字幕槽，其他场景的 `captionY` 优先于预设锚点；未指定位置时，预设从下方锚点开始做主体避让，必要时移到预设的上方锚点。省略预设时沿用旧版渲染和门禁，不写入新字段。

分镜可写 `"captionEmphasis": ["阿波罗十一号", "8天"]`：逐行匹配对齐后的字幕原文，区分大小写，左起优先、同起点选最长，重复出现可分别强调，不跨行、不重叠。匹配仅用于渲染时的字重与强调色；卡拉 OK 和词卡当前词的播放状态色优先。不改旁白、对齐、词卡分页、断行、字数、停顿或 SRT/VTT，动态字幕的时间高亮和数字/英文自动着色仍然保留。

### 逐场、逐 cue 覆盖（P2-B）

在 storyboard 场景中写 `captionStyle`、`captionPreset`，或用 `captionCues` 按 `scene.cues` 的名字覆盖某一行。例如项目默认是 `line` + `documentary-bar`：

```json
{
  "captionPreset": "archive-strip",
  "cues": { "result": "日期相差8天" },
  "captionCues": { "result": { "style": "word-cards" } }
}
```

该场各行使用 `archive-strip`；包含该短语的整行切为 `word-cards`，下一行恢复项目的 `line`。样式和预设分别按 cue > 场景 > 项目继承；显式 `"preset": "default"` 可切回默认底板。短语定位不减视觉 cue 的提前量，重复短语取首次命中。时间 cue 和短语偏移按同场景的 `[start, end)` 字幕时序定位。cue 必须存在且命中某行，两个覆盖不能指向同一行。

只有与项目默认不同的值才写入 `timeline.captions.items[].style` 或 `.preset`。是否分页由项目样式决定：整行项目切到词卡时仅高亮行内当前词；词卡项目切到其他样式时保留原页及其时间。字幕显隐、`captionY` 和设备保留区仍优先。覆盖不改变屏幕显示的文字及时间，也不改变对齐、SRT/VTT 或声音。

验收使用 `examples/p0-documentary` 的冻结素材、时序与 `launch` / `dates` 固定帧，不重调 TTS；检查混排、强调、常规字对比度至少 4.5:1，并核对字幕不盖住 NASA 来源条或数据图。

### 跟读高亮与语义换行

`"captions": { "style": "karaoke", "readingHighlight": false, "wrap": "smart" }` 关闭跟读颜色、词卡当前词底色及动态字的跟读效果，但保留作者指定的 `captionEmphasis`、字幕样式底板与词卡切页时序。`readingHighlight` 缺省为开启；静态 `line` 不受此开关影响。

`wrap: "smart"` 只在当前展示行或词卡超出可用宽度时换行，优先在句逗和词边界处分行、均衡行宽，并尽量避免行首标点和单字尾行；英文词、日期和带逗号的数字不从中间切开。省略 `wrap` 则沿用原断行。两个选项独立，不更改旁白切分、语音对齐或导出的 SRT/VTT。

## 外部 SRT/VTT 导入（G2）

把 UTF-8 `.srt` 或 `.vtt` 放在项目目录下（如 `plan/subtitles.vtt`），在 `onevideo.json` 配置：

```json
{ "captions": { "external": { "file": "plan/subtitles.vtt", "offsetMs": -250 } } }
```

- `captions.external` 接管整条字幕轨（内嵌显示和发布的 SRT/VTT）；无 cue 的区间不补旁白字幕。删除该配置即恢复原轨。使用平常的 `onevideo validate`、`preview`、`render`、`publish`，不另写旁白、时序或音频文件。场景的字幕显隐和项目 `enabled` 仍控制内嵌显示，不过滤发布轨。
- 默认以剪辑首帧为零；若加 `"scene": "launch"`，改以该场景首帧（该场旁白音轨起点，含片内前置静音）为零。`offsetMs` 默认 `0`，正值推迟、负值提前。拼接的旁白若没包含剪辑停顿/留白，应先按剪辑重定时或用单场景时钟；不自动推断偏移、拉伸或按文案匹配。每个画幅以自己的编译切点重新绑定；宽高、`captionY` 和避让仍按该画幅算。
- 边界以帧时钟四舍五入到毫秒计算，cue 是 `[start, end)`。必须按开始时间排序、无重叠，同一剪辑切点可作为前一行终点及后一行起点。偏移后每行必须完全落在一个场景内；跨场景请先在切点拆行。场景/剪辑超界、未知场景、非法或倒置时间戳、空轨/空行、文件缺失或无效 UTF-8 都使导入失败，不裁切、不静默跳过、不退回旁白字幕。
- 支持纯文本单行/多行、BOM、LF/CRLF、SRT 序号、VTT 标识符和 `NOTE`。VTT 字符引用会还原为纯文本，重新导出时转义；不支持 VTT 样式、定位参数、内嵌标签/时间戳和 `X-TIMESTAMP-MAP`。本地项目相对路径必须指向项目内的普通文件，不能位于发布输出目录 `out/publish/`。
- `timeline.captions.source` 保存外部文件类型、项目相对路径、原始文件 SHA-256、时间基准、场景（如指定）及偏移；每行 `externalCue` 是从 1 开始的源文件 cue 顺序。修改源文件会使预览证据过期。外部区间不是实测词时间：按原区间显示整行，不派生词、词卡或逐词高亮，也不套用旁白行的样式 cue；场景强调和底板仍可用。导出保留文字、换行和偏移后的毫秒区间，不承诺原容器的序号、标识符和注释逐字节往返。

- 同时启用双语时，`captionTranslations` 按当前画幅绑定到同场景的导入 cue，`line` 是场内从 1 起算的顺序（不是全文件的 `externalCue`），`source` 须逐字包含原 cue 的换行。译轨继承导入时码，源轨与译轨继续独立开关和导出。未启用导入时，绑定方式不变。
## 验收

1. 现有风格编译结果不增加字段；词卡缺少时间时回退。混排中文、英文、带分组金额和标点能原样拼回；仅在合法词边界换页，不跨行、跨场景。覆盖停顿、宽度、句逗边界及竖/横版分页差异。
2. 精确测试页切换、词头/词尾和静音间隙；同一行的 SRT/VTT 在新旧样式下逐字节相同。检查项目 schema 接受新预设、架构测试仍通过。
3. 运行 `npm test`、`npm run typecheck`。同一套真实 Qwen3/Fish 旁白分别做横、竖版前后渲染，保存词首附近 PNG 和视频，检查高亮和底板；每个画幅报告 CTC 对齐的词起点平均/最大绝对偏差。标准词时间不得因换风格发生变化；单报帧量化、对齐误差及约 150 ms 之外的离群值。

## 双语字幕轨（G1）

- 项目配置示例：`"captions": { "bilingual": { "sourceLanguage": "zh-CN", "translationLanguage": "en", "sourceBurnIn": true, "translationBurnIn": true, "exportTranslation": true } }`。使用不同的语言标签；原轨与译轨硬字幕可独立关闭（默认均开），`captions.enabled: false` 仍关闭所有硬字幕。可选译轨导出默认关闭，不受硬字幕开关影响。
- 分镜按画幅填写 `"captionTranslations": { "16:9": [{ "line": 1, "source": "第一行字幕", "text": "Full translation for the subtitle file", "shortText": "Short translation", "origin": "machine" }] }`。绑定到同场、同画幅标准字幕的 1 起算行号，且 `source` 必须逐字一致；重复行号、过期原文或未启用双语时报错。横竖版可能切在不同位置，分别填写；同一画幅中未填写的行不显示也不导出译文，不借用相邻译文。
- 译文复用源行标准起止时间，不生成词时间，不延长、不抢占下一行。硬字幕从完整译文、作者提供的短译依次选择：按非空白字素计每秒最多 9（中日韩）或 17（其他），且必须适合最多两行和当前安全区；都不合格则仅保留可见的源轨。可选轨仍导出完整译文及原时码。机器译文只保留机器来源（`machine`，另可显式写 `human-authored`），从不标记为人工核对。
- 两轨共用字幕底板、淡入淡出和场景显隐；原文在上，较小的静态译文在下，用独立换行和留白区隔。沿用横/竖版字幕宽度与锚点、设备槽，不突破既定画幅；不改变单轨的样式、旁白、时序或既有 SRT/VTT。
- 发布包中 `captions.<language>.srt/vtt`（主版）和 `captions.<aspect>.<language>.srt/vtt`（变体）是独立可选轨；`publish.json` 声明原轨及译轨语言、译轨文件和来源。它们不是容器内封装的轨道，不自动发布到平台。

## 实测词时间（G4）

- `tts.wordTiming: true` 在 `onevideo tts` / `build` 整理好最终场景 WAV 后启用本机 Whisper；省略或填 `false` 保持既有逻辑，无新增 ASR 依赖。既有 `tts.acceptance` 仍独立检查发音，可以单独使用，不作为 G4 的实测来源。ASR 不修改旁白、标准行区间、cue 或 SRT/VTT 输出。
- 设置对象可指定 `provider`、`model`、`language`、`minConfidence`（默认 0.6）和 `minCoverage`（默认 0.5）。`whisper-local` 使用本机已安装的 Whisper（可用 `ONEVIDEO_WHISPER_CMD` 指定命令；首次使用可能下载模型，单场最多 180 秒）。仅显式选择 `openai-api` 才向配置的可信 `baseUrl` 上传 WAV，使用 `keyEnv`、既有计费账本和 free-only 限制；不自动切换到远程。缓存留在本机私有工作区，可能含完整听写。离线可用 `transcript`：读取带精确 `wavSha256` 的 `<wav>.transcript.json` 或 `plan/transcripts/<scene>.json`，除非明确声明 `wordTimingSource: "measured-asr"`，否则不认定实测。提供方输出含 `text`、`words: [{ text, start, end, confidence? }]`（`word` 也可；时间为 WAV 内秒数）及可选整体可信度；只有行或段时间不够。
- 数字、日期、英文等展示 token 保持完整。只在标准行窗口内、用可信且有序的完整 ASR 词区间作锚；精确比较归一后的文字与词组，取真实起止边界而不拉伸到行尾。低可信度、越界、冲突和文字错配不算实测；未提供可信度时不把该词当成可信锚。部分匹配且达到覆盖门槛时在锚之间插值，不能分配正时长、低覆盖、仅有段时间或服务不可用时整行使用既有估算，不阻断旁白或出片。
- `plan/timings.json` 场景报告 `wordTiming` 记录提供方、WAV 哈希、行和设置指纹、行级状态及覆盖（已匹配展示 token / 全部展示 token）。时间线用 `wordTiming.status` 区分 `measured`、`partial`、`not-covered`，词上分别标记 `timingSource: "measured-asr"` 和 `"estimated"`。G2 的导入 cue 保留 `timeline.captions.source` 与 `externalCue` 来源；即使启用 G4，外部 cue 及标为 `lineTimingSource: "imported-line"` 的区间也只显示整行，不附加实测或估算词时间与词卡。
- 已有分析只绑定同一 WAV 和同一行表。换字幕主题、底板、排版或重新编译时间线只读缓存，不运行 ASR 或合成旁白；重新切出不同的行时不能直接复用旧行的词报告，可先用估算。相同输入的 build 复用分析（也包括降级状态）；显式重跑 `onevideo tts` 可重试未覆盖/部分覆盖，不需要强制重新合成旁白。现有 `maxChars` 在生成标准行时仍可改变切分，不等同于渲染端换行。

## ASS 字幕导出（G3）

在 `onevideo.json` 添加 `"publish": { "exportAss": true }`，按原流程运行 `onevideo publish`。主版生成 `out/publish/captions.ass`，每个获审画幅从自己的时间线生成 `captions.<aspect>.ass`（如 `captions.9x16.ass`）。双语另开 `captions.bilingual.exportTranslation` 时，另出 `captions.<language>.ass` 或 `captions.<aspect>.<language>.ass`；使用完整译文及原行时码，不使用硬字幕短译或按读速筛掉译文。双语 ASS 是两条独立可选轨，不是叠在同一底板的双行硬字幕。

- ASS 与 SRT/VTT 读取同一份标准 cue（也支持 G2 导入）；不受硬字幕开关影响。ASS 时间使用全片时钟，起止各四舍五入到厘秒（5 ms 进位），正时长 cue 取整后至少 1 厘秒；不足一厘秒时可能与相邻 cue 共享一个显示区间。异常时间跳过并报告。导出不改时间线、SRT/VTT 或内嵌字幕；默认不出 ASS，关闭后再发布会清理此前清单声明的旧 ASS 文件。
- `PlayResX/Y` 使用当前画幅像素宽高。复用短边字号缩放、横/竖安全宽度（80%/88%）、逐 cue 的预设与锚点以及设备保留槽；横/竖版原轨字号分别为 42/54（短边 1080 时），译轨为 32/40。支持 `default`、`documentary-bar`、`clean-lower`、`archive-strip` 的底板内边距、圆角与不透明度，用独立矢量事件画底板。使用主题字体族列表的首个名称，不嵌入字体；字形、字重、字宽和行高由播放器替换/近似，不保证与浏览器逐像素一致。
- 保留原文的显式换行，必要时使用共享语义换行；这些换行写成 ASS 的 `\N`。作者强调以粗体和强调色保留。普通花括号转义，普通反斜杠后加入不可见的 U+2060，避免把原文的 `\N`、`\h` 或覆盖标签误作指令；控制字符替换为空格。推荐 libass 播放。
- `karaoke`、`kinetic`、`word-cards` 降级成静态整行；不导出硬字幕独有的淡变、预读/延迟窗口、CSS 字影或逐词效果。不支持的主题底板颜色用黑色替代。发布时按轨报告降级，`publish.json` 的 `ass` 字段为主版及各变体记录分辨率、文件、cue 数、语言（若已知）、来源与降级；外部轨保留源文件 SHA-256、时钟、偏移等信息，译轨保留译文来源，不将机器译文标记为人工审核。

## 不在本轮

主题、画面风格、出片模式、质检、语音供应商及声音混音不改；见 [架构边界](architecture.md)。
