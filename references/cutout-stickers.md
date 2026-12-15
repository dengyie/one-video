# 抠图贴纸

把已收集且取到本地的图片变成前景贴纸：亮底上逐件入场，白色轮廓与柔和彩色投影分离主体，纸签说明身份，印章给结论。抠图不改背景层、字幕或配音；不写贴纸叠层的旧项目保持原样。

## 准备图片

```bash
python3 -m venv ~/.venvs/onevideo-cutout
~/.venvs/onevideo-cutout/bin/pip install Pillow
export ONEVIDEO_PY="$HOME/.venvs/onevideo-cutout/bin/python"
onevideo assets cutout launch --tolerance 24
```

带透明度的图片保留原 alpha。纯色或近纯色背景按边缘主色，从图片外沿向内去除连通背景；不会把主体内部同色区域全部删掉。`--tolerance` 是每通道允许的 0–100 色差（默认 24）。结果不满意可调阈值、预裁画面或改用模型。照片、复杂背景用本地 U²-Net：

```bash
~/.venvs/onevideo-cutout/bin/pip install numpy onnxruntime
onevideo assets cutout launch --model ~/models/u2netp.onnx
```

模型文件自行预取（例如 [rembg 的 u2netp.onnx](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx)；完整 `u2net.onnx` 同样支持）。运行时只用 CPU，不访问网络。输出是紧裁的 RGBA PNG，缓存键包含源图字节与模型指纹或平底阈值，相同输入复用；`--force` 重做。工具把路径和源图哈希写进 `plan/assets.json` 对应条目的 `cutout`，沿用原素材的许可和来源。重取并改变源图后，使用该贴纸的分镜需要重跑抠图；项目交接时一并保留 `public/assets/cutouts/`。

## 分镜

把下面放进场景的 `overlays`：

```json
{
  "type": "sticker",
  "asset": "launch",
  "at": 1.2,
  "duration": 2.4,
  "x": 0.72,
  "y": 0.43,
  "size": 420,
  "outlineWidth": 8,
  "outlineColor": "#ffffff",
  "shadow": { "color": "#8b326655", "x": 5, "y": 11, "blur": 11 },
  "tags": ["早期版本", "掌机"],
  "stamp": { "text": "交换成功", "color": "#a02657", "angle": -9 },
  "entry": "slap"
}
```

- 时间、定位和画幅覆盖沿用叠层的 `at`、`x/y`、`on/place/offset`、`aspects`。`size` 是主体的长边（默认 360）；尺寸、描边和阴影用 1080 短边的布局单位。描边默认白色 8，设为 0 关闭；`shadow: false` 关闭柔影。
- `entry` 可用 `pop`（默认）、`slap`、`wobble`、`none`。纸签与印章可各自省略。标签建议用短词；给下方标签留空间，别压字幕。印章在贴纸出现后单独落下。
- 用 `onevideo stills` 查看印章落下后与字幕同屏的构图。正式交付保留净版，有字幕的版本另出。
