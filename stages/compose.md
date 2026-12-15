# 阶段：compose / render — 合成与渲染

**产物**：`plan/timeline.json`、`public/music/`、`public/sfx/`、`out/<name>.mp4`

## 步骤

```bash
onevideo bgm          # 单独准备 BGM
onevideo sfx          # 只准备音效，无需重新准备 BGM
onevideo timeline     # 编译时间轴：场景时长、字幕、cue、旁白区间
onevideo stills       # 每场景一帧（默认 70% 处）→ out/stills/，逐张看
onevideo preview      # 全部场景静帧（默认 30%/70%）铺成 out/qc/preview-*.jpg + plan/preview.json
onevideo approve preview   # 用户看过联系表并同意之后
onevideo render --draft   # 半分辨率快速版（可选，不需要 preview 审批）
onevideo render       # 正式渲染净版 h264 + aac（需要 preview 已审批且没变）
onevideo render --with-overlays   # 保留净版，额外输出字幕/水印合成版
```

主片（包括草稿、片段和其他画幅）保留画面与声音，不烧录字幕或水印。可用 `--with-overlays` 或在 `onevideo.json` 设置 `"render": { "withOverlays": true }`；`build` 出片时也支持此选项。合成版写在净版文件旁，如 `out/versions/v3.with-overlays.mp4` 或 `out/<name>.9x16.with-overlays.mp4`，只叠加已配置的字幕和水印，不替换主片。`publish` 仍可单独输出字幕，Studio、stills 和预览仍显示配置的叠加层。

## 预览审批（preview）

整片渲染之前，先让用户看画面：`onevideo preview` 记录当前时间线、引用媒体和审片证据的内容哈希。时间线改动、同路径替换素材或审片图、删除引用文件都会使预览过期，正式渲染被拦，需重新 preview 并审批；旧预览也必须重做。`render --draft`、`--scenes`、`--from/--to` 和其他画幅不受限制，用来迭代。`plan/preview.json` 里的 `layout` 列出当时的 layout / rhythm 问题，给用户看之前先处理掉。

可在项目里开启 `gates.elementDensity`；`onevideo validate` / `timeline` 会报告每场与全片的新元素入场间隔，对中位数超出 1.2–1.6 秒或超过 3 秒没有新元素的区段告警。镜头移动与背景微动不抵消这类告警。

## 水印（`watermark`）

`onevideo.json` 的 `watermark` 可以写一个字符串（旧写法），也可以写对象：

```json
"watermark": { "text": "芒果视频", "sub": "mangoqwq.com", "logo": "brand-logo", "position": "top-right", "style": "badge" }
```

默认 `style: "badge"`：半透明玻璃胶囊，左边圆形 logo（`logo` 是素材 id，或用 `icon`），主文字加一行小字，随画幅缩放并避开字幕区；`style: "text"` 退回纯文字。`null` 关闭。

`onevideo studio` 打开 Remotion Studio 实时预览本工程。

## 时间轴怎么算

- 场景时长 = 旁白时长 + hold（默认 0.5s），不低于 `minDuration`；无旁白场景用 `duration`（默认 4s）。
- 字幕是绝对时间，来自每句的实测起止。
- 音乐在旁白区间自动压低到 `duckTo`，0.35s 渐变。
- 转场音效（`sfx.transition`）放在每个场景开头。
- `onevideo sfx [name,…] [--aspect 9:16] [--force]` 可另外准备指定音效；`music --sfx name,…` 和 `build` 保留原行为。已有可编译的实测时间时，`sfx` 刷新对应画幅的音轨清单；只记录实际放置的 cue，不把预准备的素材算作已播放。

### 声音导演计划

空白项目默认开启 `"soundDirection": true`。已有项目可在 `onevideo.json` 中加入该设置后重新运行 `onevideo timeline`。该开关独立于 `directorIntent`；未开启时编译和播放不变。计划用已有脚本的 `beat`、主张引用、镜头证据或数据场景、实测旁白和分镜 cue 决定何时播放、压低和静音，不生成新的音源。

- 开场先给问题留白，转折在 `turn` / `reveal` cue（否则用首句或场景起点）附近暂收 BGM；结尾在 `landing` / `resolve` cue 后收掉 BGM 和 SFX，未标 cue 时取末句结束前约半秒。来源页和 credits 只保留原旁白及画面音轨，BGM 和 SFX 都留白。图表和证据场景在旁白下压得更低。
- 自动 SFX 只在已有音效候选靠近叙事锚点时允许（`hook`、`turn`、`climax`、`reveal` 或章节开头，每场最多一个）；不会因开启本计划而新增音效。手写音效仍遵守静音窗口。旁白内起播的音效用较低增益，跨入静音窗口的尾音在边界截断。
- `plan/timeline.json` 的 `soundDirection` 记录每场理由、锚点和 BGM/SFX 的绝对帧半开区间，`plan/audio/<cut-id>.json` 保存同一计划和实际音轨放置。Remotion 与外部混音用同一 BGM 包络；配音、字幕和画面编排不变。清单和 QC 将听感标作 `not_checked`：真实听感、对白遮蔽和音乐是否服务叙事仍需人工盲听，技术检测不能替代。

### 音轨溯源

`timeline` 和 `render` 生成 `plan/audio/main.json`；指定其他画幅渲染时写 `main-9x16.json` 等。格式见 [audio-manifest.schema.json](../schemas/audio-manifest.schema.json)。它记录旁白、BGM、音效实际引用的项目内文件及 SHA-256、可读取的源音频规格、布局与旁白区间，以及文档能核实的来源。没有旁白或没有 BGM 的切版不会补出空轨。旧素材没有可信的来源记录时标为未知；当前的配乐配置不证明缓存字节的来源，音效库授权只在内容哈希匹配时记录，旁白回退沿用已落盘的整片记录。

`onevideo narration [--aspect 9:16]` 从现有实测旁白刷新该画幅的音轨清单：记录实际使用的场景 WAV、合成请求指纹（不含字幕切分和后处理标签）、已知音色及整片回退。它不调用合成、不改写 WAV 或实测时间；其他画幅可以在内存中将主画幅的实测时间投影到新字幕行。时间过期、不完整或缺少旁白 WAV 时保留上次清单。需要生成或更新旁白时仍用 `onevideo tts`。

编排时间使用 48 kHz 整数时钟：画面 cue 先沿用现有帧定位，再换算样本；旁白说话窗直接投影现有实测时间。区间为半开区间，旁白与音效的摆放时长指播放器的挂载窗口（不是有效发声时长）。源文件的样本数按 FFmpeg 解码后的 48 kHz PCM 计数，不使用码率估算时长；记录清单时不保存解码的 PCM。BGM 仍沿用现有 offset、循环、淡入淡出与 ducking。

源清单将 BGM 的基础布局记录为整片段落或程序配乐的情绪段，并以 `legacy-v1` 描述 Remotion 内置混音的基础参数。开启声音导演时，另外按 `soundDirection` 应用分段增益。实际交付的外部母带和 mux 另记在成片旁的 `stems.json`。

渲染时保存不可变快照 `plan/audio/snapshots/<sha256>.json`，在渲染日志与成片的 `.qc-bounds.json` 中记录其路径、SHA-256 及本次输出的闭区间帧范围（自定义输出也有 sidecar）。QC 只从与成片身份匹配的 sidecar 报告该引用，不拿当前清单替代历史成片的记录。归档保留清单和已归档画幅的 sidecar；记录本身不改变音源文件的授权或归档范围。

### 影子混音（不替换成片声音）

`onevideo mix [--aspect 9:16] [--compare [MP4]]` 需要 PATH 中可用的完整 FFmpeg。它只用清单里的音轨、时钟及 DSP 参数来制作双声道 48 kHz PCM，输出到 `out/mix/<cut-id>/`。缺少音源、SHA-256 不匹配或当前清单过期时告警，不替换上次输出。未使用的音轨输出静音；不会用静音替代缺失的音源。旧版当前清单没有输入哈希，先用 `timeline`、`narration` 或 `render` 刷新。

`voice.wav`、`music.wav`、`sfx.wav` 相加得到 `legacy.wav`；`master.wav` 及 `master-*.wav` 使用同一固定增益，综合响度达不到目标时优先遵守 PCM 真峰值上限。第一遍用 FFmpeg loudnorm 测量，第二遍用固定增益，绝不回落到动态归一。使用现有 QC 响度目标，PCM 最多 −1.5 dBTP（项目上限更低时从严）。

 `--compare` 使用默认 MP4 或指定文件关联的清单快照和帧范围（历史成片不借用当前清单）；`report.json` 写出 AAC、legacy 与 master 的 LUFS / dBTP / LRA、legacy 的相关系数、对齐偏移和残差。分段比较只测其录制范围，归一增益仍按整片计算。分轨相关系数以混合 AAC 为参照，不是隔离分轨的对比。正的偏移表示影子混音比 AAC 晚。命令不修改渲染、播放器、音源或时间轴。

### 成片母带与分轨

`render` 默认在 Remotion 渲染后将外部母带编码为 48 kHz、192 kb/s AAC，保留画面码流和 faststart。分段成片只取该帧范围的 PCM，沿用整片归一增益。若系统 FFmpeg 不可用、输入缺失或过期、或封装校验失败，会告警并保留 Remotion 原声；可用 `render --legacy-audio` 直接关闭替换。

成功时在实际 MP4（默认主版为 `out/versions/vN.mp4`）旁写入 `<文件名>.mp4.stems/`，内含 `voice.wav`、`music.wav`、`sfx.wav`、`master.wav` 和 `stems.json`。分轨采用与母带相同的线性增益，可相加；JSON 记录源清单 SHA-256、帧范围、采样时钟、各 WAV 哈希、响度和封装记录。`onevideo stems [--aspect 9:16 | --video vN]` 查看对应成片的分轨。归档默认不上传分轨；可用 `publish --stems` 或 `archive --stems` 显式上传。若网关拒绝过大的 WAV，则告警并保留本地文件。

恢复归档时仅保留与本地 MP4 哈希相符的已归档分轨。外部分轨缺失或不匹配时，`stems` 仅在源清单仍有效且重新混出的 AAC 与成片一致时重建分轨，不会改写 MP4。若成片保留了 Remotion 原声，`stems` 和 `publish --stems` 则继续使用 Remotion 分轨导出。旧版视频被清理时，其本地分轨也会删除。

## 渲染前必须

- `validate` 0 error。render 会重新编译并跑门控，有 error 时拒绝渲染（`--force` 可跳过，仅限调试）。
- 看过全部 stills：文字溢出、元素重叠、数字格式、图表刻度。
- `stills` / `preview` 渲染时会量出每帧贴纸（image/icon/lottie/stamp/word）和画面文字的实际位置。贴纸挡住标题、图表标签或卡片字时报 `[probe]`，并给出能避开的 y；`preview` 还会把这些写进 `preview.json` 的 `layout`。字幕、水印、署名不计。挡字是按贴纸实际画出的形状算的，斜贴的印章不会因为外框而误报。结果存在 `out/qc/probe.<画幅>.json`，`onevideo fix` 会把建议的 y 一起列出：主画幅改 `x`/`y`（钉在元素上的改 `offset`），其他画幅只写该贴纸的 `aspects["9:16"]`，横版不动。上下避不开时会往左右挪，也会避开其他贴纸。画面文字被画框切掉（9:16 里的大标题、推镜把标签推出画面）同样报 `[probe] … runs off the … edge`，没有贴纸的场景也查。画面文字被另一段画面文字或它的底板压住（地图标签叠在一起、图表标签挤在一起）报 `[probe] … text "A" covers "B"`：按实际绘制的上下层逐点测，同一张卡片里的字、正在淡入淡出的字、同一段字画两层（重影、描边）不算，被容器裁掉看不见的部分（数字翻牌的转轮）也不算。画面本身已经避开的不会再报：footage 大标题和 kicker 会自动缩小字号，保证在标题显示期间、按 `shots` 推近后仍放得进画面；地图上的钉子标签贴到右边缘时换到左侧，国家和航线标签收进当前镜头可见的范围，并且逐行让开已经出现的标签（国家标签往下、航线标签往上）。其他场景被推镜推出画面的字仍然只报，不自动改。文字容器自己裁掉的部分（遮罩、滚动条）不算。

## 归档到 MangoDrive（archive / restore）

成片、版本、发布包、plan、配音和素材都可以放到 MangoDrive（OpenList 聚合的 Google 云盘），本地只留最近几版。

- 配置只在环境变量（VM 上是 `/etc/onevideo/env`，chmod 600）：`ONEVIDEO_DRIVE_URL`（以 `/api` 结尾；公网入口每个请求 ≤100 MB，内网网关不限）、`ONEVIDEO_DRIVE_USER`、`ONEVIDEO_DRIVE_PASS`（OneVideo 专用的 app 账号，不用管理员账号）、`ONEVIDEO_DRIVE_ROOT`（默认 `/onevideo`）。不写进任何项目文件。
- `onevideo archive`：上传新增或改动的文件到 `<root>/<name>/`，每个文件上传后回读算 sha256，对上了才记进 `plan/archive.json`；`--dry` 只列出要传什么；`--prune` 删掉本地比最近 `--keep`（默认 2）更旧的 `out/versions/vN.mp4`（只删已归档且未改动的）。
- 上传的：`out/versions`、`out/publish`、其他画幅成片、`plan`、`public/assets`、`public/audio`、`plan/assets.json` 引用的 `public/luts/*.cube`、`onevideo.json`、`state.json`、`out/renders.json`。不上传：帧序列、stills / QC / 预览图（随时可再生成），以及 `public/sfx`、`public/music` 和链到音效库的文件（授权素材不出本机）。
- `onevideo archive --all [--in dir]`：归档目录下每个项目（有 `onevideo.json` 的子目录），某个失败不影响其他，最后汇总；默认跳过最近 600 秒内写过的文件（`--settle` 调整），免得把渲染或同步到一半的文件传上去。VM 上 `deploy/systemd/onevideo-archive.timer` 每晚 03:30（北京时间）在 `/srv/onevideo` 跑 `archive --all --prune`。
- `--prune` 对完整版、`-draft`、`-part` 分别保留最近 `--keep` 个；`render vN` 被裁掉但已归档时，比较/发布会提示 `onevideo restore out/versions/vN.mp4`；`onevideo status` 显示归档文件数和时间。
- 超过 100 MB 的文件走公网入口会被拒（HTTP 413），报错会提示把 `ONEVIDEO_DRIVE_URL` 指向内网网关；VM 已经用内网网关。
- `publish` 结束后自动 archive（`--no-archive` 跳过；没配环境变量时不做）。
- `onevideo restore`：取回 `archive.json` 里有、本地没有的文件（可指定路径或目录前缀，`--force` 覆盖）；在项目外 `onevideo restore <name> --into <dir>` 从云盘拉回整个项目。

## 音乐（`bgm`）

选择曲库音乐：

```bash
onevideo lib list --kind music
onevideo lib search "calm piano" --kind music
onevideo lib fetch incompetech-cipher   # 可选：提前下载、校验并缓存
onevideo lib verify --kind music
```

在 `onevideo.json` 写 `"music": {"track": "incompetech-cipher", "offset": "auto"}`，然后运行 `onevideo bgm`。缺少缓存时自动下载并核对目录中的原始 SHA-256；显式选择的曲目不可用时不会静默换曲。缓存默认在 `~/.cache/onevideo/music`（遵循 `XDG_CACHE_HOME`，可用 `ONEVIDEO_MUSIC_CACHE` 覆盖）。目录保留授权、风格、估计 BPM 和实测响度；未知的曲调、段落或循环点不猜测。可用 `onevideo lib import <listing.json|HTTPS URL> --kind music` 批量导入：提交符合 [曲库 schema](../schemas/music-catalog.schema.json) 的条目数组（可省略 `sha256`，`bpm` 和 `audio` 由导入生成）。

`ONEVIDEO_MUSIC_CACHE` 的相对路径以 OneVideo 安装目录为准，而不是当前项目目录。

节拍和小节重拍随配乐循环延伸；曲库中的 `loop_points` 若能对齐到至少一帧，就限定循环的音频区间，`offset` 仍是原音频内的时间。

AI 曲目同样使用 `music.track`。生成需要单独的 Python 环境（Linux x86-64 CPU；普通 npm 安装、测试、渲染不安装模型）：

```bash
python3 -m venv ~/.local/share/onevideo/musicgen
~/.local/share/onevideo/musicgen/bin/pip install -r cli/py/requirements-musicgen.txt
export ONEVIDEO_MUSICGEN_PYTHON="$HOME/.local/share/onevideo/musicgen/bin/python"
onevideo lib generate musicgen-quiet-clock
onevideo lib fetch musicgen-quiet-clock
```

首次生成下载约 2.4 GB 的权重；CPU 生成约 30 秒配乐需要数分钟。目录不托管成品音频；`generate` 使用锁定的模型版本、参数和种子生成，只有原始 WAV 的 SHA-256 相符才缓存为原曲。不同 CPU 或依赖可能得到不同字节；此时可用 `--source <原始.wav>` 导入哈希相符的原件（无需 Python），或显式加 `--accept-variant` 生成新的本地目录 ID 和本地哈希，不替换原曲。在使用远程渲染工作机前，先在本机运行 `onevideo bgm`，让已验证的 WAV 和节拍网格随项目同步。没有选定曲目时，仍可用程序化合成。

新版 MusicGen 配方在转换为 PCM16 前仅降低超出 −1 dBFS 余量的浮点波形峰值，避免源 WAV 削波。旧版 `fbgemm-int8-v1` 配方仍按原方式编码，以复现已保存的本地变体及其哈希。目录哈希变化后，旧缓存不会被当作新版本复用。需要修复且允许再分发的第三方源（如 Stoic Morning）可随仓库提供；`lib fetch` 同样先核对 SHA-256 再生成播放缓存。

如果只缺少生成的原始 WAV，且归一化 WAV 与节拍网格通过哈希校验，`lib fetch` 仍可复用播放缓存，`lib verify --kind music` 会通过并提示用 `lib generate` 补回原件。原件存在但哈希不符仍视为损坏。

`file` 是曲库以外的自带音乐（`public/` 下的相对路径，需有授权），也可用于在外部生成的音乐；用 `credit` 写明曲名 · 作者 · 许可，不能同时指定 `file` 和 `track`。曲库和自带音乐准备时保留原文件，用完整 FFmpeg 生成独立的 48 kHz 立体声 WAV，以固定增益向 −20 LUFS 归一，优先遵守 −1.5 dBTP 上限，并生成节拍缓存。没指定曲库或文件时仍可合成：`ambient`（默认）· `pulse` · `documentary` · `bright` · `story`；`seed` 换旋律。`enabled: false` 关闭。

`onevideo bgm [--duration <秒>] [--force]` 不准备音效。已有新鲜旁白时间时，刷新该画幅的音轨清单，记录 BGM 来源及 SHA-256、已知的故事配乐段落，以及现有镜头吸附节拍网格对应的 48 kHz 样本位置，不改变吸附或播放。`onevideo bgm --aspect 9:16` 只读复用主画幅已准备的配乐及节拍网格，并只复用旁白、不触发合成；更换预设、时长或强制刷新请在主画幅执行。没有可用时间时，主画幅可准备曲库或自带音乐，或用明确的 `--duration` 生成配乐，但不刷新清单。`onevideo music`（包括 `--sfx`）和 `build` 保留原先同时准备 BGM 和音效的行为。
