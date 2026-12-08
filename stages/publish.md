# 阶段：publish — 发布包

**产物**：`plan/publish.json`、`out/publish/`

发布需要通过 QC 并已人工签核的同一成片版本；校验版本文件的 SHA-256，不能用 `--force` 跳过。网页分档补做也只接受 `plan/publish.json` 所记录的同一成片字节；旧发布记录缺少哈希时须重新发布。

```bash
onevideo publish
```

前提：QC 不是 FAIL，且 `review` 阶段已审批（`onevideo approve review`）。重跑 qc 会让审批变 stale，需要重新看帧、重新审批。

生成：

- `captions.srt` / `captions.vtt`：字幕（与成片一致的时间轴）
- `chapters.txt`：章节时间戳（来自脚本 `chapter` 字段，首个章节从 00:00 开始）
- `description.txt`：标题、摘要、章节、资料来源、素材署名
- `plan/publish.json`：上述内容的结构化版本 + 警告
- `--formats 9:16,1:1,4:5`：纳入同一剪辑的其他尺寸（竖屏短视频平台用 9:16，信息流用 1:1 / 4:5）。每个要发布的变体（无论由 `--formats` 指定还是 `out/<name>.<tag>.mp4` 已存在）都必须先独立渲染（`onevideo render --aspect 9:16`）、跑该画幅 QC（`onevideo qc --aspect 9:16` → `plan/review.9x16.json`）并人工签核（`onevideo approve review --aspect 9:16`）；未签核、过期、QC 失败或字节被改动的变体都会阻断发布，`publish` 不代为重渲染未审变体。每个尺寸带自己的 `captions.9x16.srt/.vtt`——竖屏字幕每行更短，断句和时间点都和横版不同，不能混用。`plan/publish.json` 的 `formats` 记录各尺寸的文件、SHA-256、宽高、时间线哈希、审阅报告与字幕哈希
- `--stems`（或单独 `onevideo stems`）：按组导出分轨到 `out/publish/stems/`——`voice.wav`、`music.wav`、`sfx.wav`，以及给音效写了 `stem` 的自定义组；各轨相加等于成片混音，方便在剪辑软件里重新混音

QC 结论为 fail 时拒绝生成。发布到具体平台（B站、YouTube、视频号）由用户操作；本工具不上传。

## 检查

- 简介中的数据来源是否完整、日期是否正确
- CC BY / CC BY-SA 素材的署名是否保留在简介中
- publish 输出里列出的 AI 生成素材：投稿时在平台勾选 AI 内容标识（视频内不标注）
