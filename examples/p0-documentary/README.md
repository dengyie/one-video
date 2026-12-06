# 阿波罗十一号：16:9 中文纪录片验收样片

这是一份固定的横屏验收工程：1920×1080、30 fps、目标约 43 秒。它不属于盲评样本库，也未获发布许可。

## 制作及签核

在本目录运行命令（下文的 `onevideo` 可换成 `node ../../cli/onevideo.mjs`）。

1. 审阅 `plan/proposal.md`、`plan/intent.json` 和 `plan/research.json`，运行 `onevideo approve proposal`；分别签核 `script` 和 `storyboard`。本样片在 mango 授权后记录本地审批，不代表发布批准。
2. 运行 `onevideo assets fetch` 和 `onevideo tts --dry`。将 `MANGO_API_KEY` 注入环境，运行 `onevideo tts`。项目使用 Mango 的 `/v1/audio/speech`、Fish `s3-pro` 和女声 01，不设置合成回退。若 relay 的独立转写接口不可用，可用本地 Whisper 转写现有 WAV；将转写结果和 WAV 的 SHA-256 存为相邻的 `*.wav.transcript.json`，再运行 `onevideo tts --verify`，不重合成。不可把脚本当作转写。
3. 试听最终旁白，确认日期、任务名称、停顿和音色。运行 `onevideo bgm`、`onevideo sfx`、`onevideo timeline`、`onevideo validate --need-timings`；从仓库根目录运行 `npm run typecheck` 和 `npm test`，并确认 `fc-match 'Noto Sans CJK SC:lang=zh-cn'`。本片使用两项档案素材和代码绘制的图表，不为凑素材数额外插画；素材密度最低值为本工程单独设定，原警告门槛保留。
4. 用 `onevideo preview` 生成静帧联系表，审阅并运行 `onevideo approve preview`。只运行一次全片 `onevideo render`，然后运行 `onevideo qc`；不要用重渲染代替审片。

## 固定画面对照

| 场景 ID | 从最终 MP4 取帧的位置 | 验收 |
|---|---|---|
| `launch` | 来源条完整展开后，发射旁白字幕在屏时 | 实拍、NASA 来源条和字幕互不遮挡 |
| `bootprint` | 靴印清晰且 NASA 档案编号完整显示时 | 档案照处理、构图、来源条 |
| `chapter` | 擦除完成，章节标题和副标题均完整出现时 | 换章明确，无字幕或图层串场 |
| `dates` | 第二条数据动画结束后，两条数据及来源仍可见时 | 同一零起点下 4 天和 8 天的比例、标签、来源和字幕 |
| `dates`（结尾） | 最后一条旁白和口径说明同时在屏时 | 仍能读取完整图表，并能区分日期差与精确航时 |

[`plan/baseline.json`](plan/baseline.json) 记录这次单次渲染的实际成片规格、零起始全片帧号、场景内帧号、时间戳、文件哈希和技术 QC。合成旁白的本地转写校验不等于人工音色、自然度或情绪验收。

后续主题、字幕、调色对照须复用冻结的媒体和语音时序（不能重新请求 TTS），采用同画幅、帧率及固定帧号。用 FFmpeg 从成片逐帧取图，不按关键帧或近似时间 seek：

```sh
# FRAME 和 LABEL 从清单的 frame 和 PNG 文件名取得。
mkdir -p out/baseline
ffmpeg -v error -i out/p0-documentary.mp4 -vf "select=eq(n\\,${FRAME})" \
  -frames:v 1 -threads:v 1 "out/baseline/${LABEL}.png"
sha256sum out/p0-documentary.mp4 out/baseline/*.png
```

并排检查相同帧：主题看标题、表面和信息层次；字幕看清晰度、位置和断行；调色只比较实拍、照片区域，确认字幕与来源条没有被误调色。哈希用于确认输入和证据版本，不要求有意更改后的像素仍相同。归档保存实际音视频、时序、PNG 和 QC 证据；不要把这些媒体文件提交进 Git。
