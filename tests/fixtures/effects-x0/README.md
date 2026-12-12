# X0 特效证据底片

固定 30 fps、无旁白的极小切版，覆盖特效管线要测的四组交界：两场+极短场（`short-a`→0.5 s 的 `short-b`，fade 被 40% 上限压到 6 帧）、同设备（`device-a`→`device-b`，cut）与继承世界（`world-a`→`inherit` 的 `world-b`，fade）、证据细节切入（`overview`→`detail`，`evidence-drill` → `through`，焦点取自底图深度图）、换章（`lead-in`→`chapter-two`，主题 `chapterTransition` wipe，与 P0 相同配方）。只用既有 storyboard 字段和正式 `onevideo video-handoff`（V4）导出；不新增 `effects` 对象，不另写渲染路径。

```sh
repo="$PWD"  # 仓库根目录；已安装 template 依赖、FFmpeg 和 Chromium
project="$(mktemp -d "$HOME/one-video-effects-x0.XXXXXX")"
fixture="$repo/tests/fixtures/effects-x0/generate.mjs"
node "$fixture" prepare "$project"
(cd "$project" && node "$repo/cli/onevideo.mjs" video-handoff)
node "$fixture" record "$project" "$project"/out/video-handoff/v1-*/manifest.json
```

`record` 核验冻结输入与 V4 包哈希，从横竖两幅 v1 timeline 读出每组交界的 `transitionIn`，按窗口 `[from - lead, from - lead + frames)` 取五帧：`before`（窗口前一帧）、`first`、`mid`（名义切点）、`last`、`after`（窗口后一帧）；硬切的首/中/末都是切点帧。用同一 bundle 带探针渲染这些 PNG（`out/effects-x0/v1-<V4 manifest SHA-256>/`），写出 `effects-x0-<V4 manifest SHA-256>.json`：每帧的 SHA-256、前景/背景色键层的覆盖率、包围框与重心（画面比例坐标；两场共用的色键记为 `shared`，不拆给出入两侧），以及探针量到的文字框是否在 2% 画框安全区内、是否避开该画幅的字幕带。

提交的 [manifest.json](manifest.json) 固定合成素材（纯色键，`generated`）、色键及容差、各组期望转场、安全区，以及 P0 真切点对照：由 `tests/fixtures/video-v0/baselines.json` 的场景帧和 P0 storyboard/主题推得的硬切（127/128，与 V0 基线一致）、两处 fade 和换章 wipe 的五帧号。P0 素材不随仓库分发，对照只到帧号与转场参数，不含像素。这是后续 X1–X4 的关态基准，不替代连续播放的人工验收。
