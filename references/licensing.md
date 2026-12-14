# 素材授权

`assetsGate` 用白名单：不在名单上的授权一律阻止渲染。

| 归一化 | 识别的写法 | 要求 |
|---|---|---|
| `pd` | PD、Public Domain、PDM、CC0、PD (NASA) | 无，片尾仍会列出 |
| `cc-by` | CC BY x.x | 必须有 `author` 和 `source` |
| `cc-by-sa` | CC BY-SA x.x | 同上；成片按同协议分享 |
| `pexels` / `pixabay` | Pexels License、Pixabay License | 记录来源链接 |
| `generated` | AI 生成 | 视频里不标注（画面角标、片尾都不写）；publish 提示投稿时在平台勾选 AI 标识 |
| `own` | own、self | 自有素材 |

**拒绝**：任何带 NC（非商用）或 ND（禁止演绎）的协议、“editorial use only”、未知或空授权。

## 仅供个人使用

在 `onevideo.json` 中显式设置 `"usage": "personal"` 后，已判定可用于本项目私人用途的第三方图片或视频可在 `plan/assets.json` 中声明 `"license": "third-party-personal-use"`，并用 `source` 记录真实的 HTTP(S) 来源页面。这个标记是项目方对素材用途的声明，不是版权许可；不要把来源不明、权利不明确或禁止该用途的素材标为此类，也不要将第三方素材标为 `own`。未设置 `usage` 时，白名单不变。

个人用途切片的渲染记录、QC sidecar 和 QC 报告会标记 `"usage": "personal"`；可本地渲染、审片和 QC，但不能用 `onevideo publish` 发布。小窗、剪裁和拼贴不改变原素材版权。

## 来源与优先级

`onevideo assets fetch` 的图片按 NASA Images → Wikimedia Commons → Openverse、视频按 NASA → Wikimedia → Internet Archive 搜索（都不需要 key），按“授权开放度 + 画幅贴合度 + 分辨率”打分取第一名。`PEXELS_API_KEY` 存在时可用 Pexels 的图片和视频。

- **NASA**：美国政府作品，通常是公有领域。注意 NASA 标志本身和含人物肖像的照片有额外限制。
- **Wikimedia**：逐张看授权，搜索时已过滤 NC/ND。
- **Openverse**：只请求可商用、可修改的结果。
- **Internet Archive**：只取条目 licenseurl 是公有领域 / CC0 / CC BY / CC BY-SA 的影片（按标题检索），没有 licenseurl 或带 NC/ND 的一律不要；下载 1080p 以内最清晰的版本，mp4 只是 240p 派生件时改取更清晰的 ogv / avi（Remotion 自带的 ffmpeg 读不了 .mpeg 原件）。署名照搬条目的 creator。

## 不要用

- 新闻图片、公司官网图片、截图，除非有明确授权。
- 商标、logo 作为画面主体（指称性使用除外，且不要暗示背书）。
- 可辨认的真人肖像用 AI 生成。
- 带水印的图片。

## 音乐

- 默认背景音乐是 `cli/lib/audio/synth.mjs` 程序化合成的，没有版权负担，片尾标“OneVideo 程序化合成”。
- 曲库音乐：`music.track` 指定 `onevideo lib list --kind music` 里的 ID。库里记录授权枚举、署名、来源链接、原始文件 SHA-256，以及是否可商用、可在授权条件下再分发。CC BY-NC 仅用于非商业项目；`redistributable: true` 并不解除非商业、署名等条件。曲库不随仓库或项目归档分发音频，下载内容必须匹配目录的 SHA-256。
- 曲库的署名（含响度调整说明）进入发布简介，可用于成片署名。每次编排的音轨清单记录实际播放 WAV 的 SHA-256，以及核实的曲库 ID、原始 SHA-256 和授权。制作成片不改变原素材许可；发布前按实际用途复核。
- AI 曲目以 `AI-GENERATED` 标识，目录独立记录模型、权重版本和权重许可（MusicGen Small：CC BY-NC 4.0）、提示词、种子、采样参数、输出 SHA-256 和测量值。权重许可不等于生成音频的授权；本库不对生成音频声明 CC 许可，不标记为可商用或可再分发。仅供个人非商业项目使用，发布前复核成片和平台 AI 标识要求。
- 自带音乐：`music.file` 指向 `public/` 下的文件，并在 `music.credit` 写明曲名、作者和授权，否则 timeline 会警告，简介里也不会出现音乐署名。准备配乐时生成独立的归一化 WAV，不覆盖原文件。

## 署名去向

图片和视频的 `credit`（标题 · 作者 · 授权）会进入自动生成的片尾 sources 场景和 `out/publish/description.txt`。背景音乐和用到的 CC BY 系列音效会分别列在发布文案的“背景音乐”和“音效来源”里；不会自动加进片尾。
