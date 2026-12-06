# p0-documentary 9:16 基线

`examples/p0-documentary` 的 9:16 变体（冻结素材与 16:9 冻结语音时序派生，零新增 TTS）的固定回归基线：

- `manifest.json`：渲染环境、3 个固定关键帧（launch / bootprint / dates 场景 85% 处，0.25 倍）和 `fitOverlays` refit 后的叠层位置；
- `launch.png`、`bootprint.png`、`dates.png`：对应关键帧。

运行：把冻结输入恢复到 p0-documentary 的副本（清单见 bot memory `files/p0-documentary/media.json`），再

```sh
node template/render-regression.mjs --p0-portrait <副本目录>          # 比对（PSNR ≥ 38 dB，叠层位置逐项相等）
node template/render-regression.mjs --p0-portrait <副本目录> --write  # 有意改变竖屏构图后重写基线
ONEVIDEO_P0_ROOT=<副本目录> npm test                                  # 同一检查进测试
```

16:9 基线仍是 `examples/p0-documentary/plan/baseline.json`，本目录不影响它。
