# 纯代码生成视频管线（`code-world`）

对照参考类型 1（纯代码常驻世界解说，如《县城收入断崖》）：全片在一个由代码绘制的常驻世界里推拉摇与站点切换，搭配游戏 UI 面板与旁白词时入场，**不引入任何实拍、照片、网页截图或抠图贴纸**（与代码+素材管线严格隔离）。

## 初始化

```bash
onevideo init my-world --pipeline code-world
```

默认配置（`pipelines/code-world.json`）：

- **明亮风格**：`style: "bright-play"`（不使用暗灰默认背景）；`tableau` 天空默认推荐使用 `tone: "bright"`。
- **纯代码隔离**：`drawn: true`，阶段链不含 `assets`。`drawnGate` 会阻断任何素材引用、`background: "media"`、`footage`/`media`/`parallax`/`photo-stack` 场景以及 `sticker`/`image` 叠层。
- **高密度节奏**：`narrationEntries: true` + `tts.wordTiming: true` + `gates.elementDensity: true`（目标中位新元素间隔 1.2–1.6 s，任意空窗 ≤ 3 s）。
- **声音与节拍**：`soundDirection: true`，`music: { preset: "pulse", volume: 0.24, duckTo: 0.11 }`（停顿处保持可闻 BGM 床，不出现纯人声），`sfx: { transition: "auto", overlays: "auto", motion: "auto", volume: 0.45 }`。
- **净版 + 可选字幕**：`onevideo render` 默认交付无字幕无水印的净版主片；`onevideo render --with-overlays` 同步输出带底部单行字幕与水印的 `.with-overlays.mp4`。

## 视觉词汇

1. **常驻世界与站点（`tableau` + `inherit: true`）**：
   - 背景：`{ id: "sky", type: "sky", tone: "bright" }` + 轻微慢速云层（背景动效保持低幅度）。
   - 世界道具：`city`（楼群）、`stepped-cliff`（阶梯台地，支持 `anchor: "ledge"`）、`crowd`（Q 版群像，待机呼吸微动）。
   - 隐喻与对比元素：
     - `threshold`：横向虚线门槛（如“运力线”“温饱线”），带右侧标签牌。
     - `divider`：竖向分割线或锯齿裂缝（`variant: "line" | "rift"`），支持 `leftLabel` / `rightLabel` 左右对立标题。
     - `badge`：随镜头视差移动的世界内引线标签/数字牌（`text`、`subtext`、`status: "ok" | "no" | "warn"`、`dx`/`dy`）。
   - 首尾呼应：尾场相机关键帧设 `returnToOpening: true`，回到首场机位收尾。

2. **游戏 UI 面板（`hud` 叠层与 `canvas`）**：
   - 在任意 `tableau` 场景上直接叠加 `{ type: "hud", hud: "<kind>", ... }`，或在 `canvas` 中使用同名 `type`，自动配 `ui-pop` 音效与字幕带避让检测。
   - 面板种类：`route-tree`（路线分支树）、`comment-feed`（评论流）、`progress-bar`（进度条）、`lock`（上锁/解锁状态）、`choice-card`（2–3 项角色/方案选择卡，`value` 高亮选中项）、`counter`（计数/倍率牌，支持 `scan: true` 扫描框脉冲）。

3. **旁白词时入场（`narrationTerm`）**：
   - 在 `tableau.props.elements`、`canvas.props.items` 或 `overlays` 上写 `narrationTerm: "关键词"`，编译时自动对齐实测词时起点（见 [narration-entries.md](../narration-entries.md)）。

## 交付检查

1. `onevideo validate --need-timings`：`drawn`、`layout`、`rhythm`、`element-density` 无 error；`element-density` 中位间隔落在 1.2–1.6 s、最长空窗 ≤ 3 s。
2. `onevideo render --with-overlays`：生成净版 `out/{name}.mp4` 与字幕版 `out/{name}.with-overlays.mp4`。
3. `onevideo qc`：核对整体响度（约 −14 到 −16 LUFS）、停顿处 BGM 床可闻、关键帧无裁切与字幕遮挡。
