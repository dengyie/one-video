# 片段验证：一场雨的两种读法

16:9 纯代码样片，用 `paper-explainer` 和 `data-animation`；雨量为明示的模拟输入。另见 [素材拼贴样片](../fragment-collage)。先核对 `plan/proposal.md`、`plan/intent.json` 和 `plan/script.json`。用预装了 Noto CJK 字体的环境，在本目录运行：

```sh
onevideo approve proposal
onevideo tts
onevideo music
onevideo sfx
onevideo render --with-overlays --out "$PWD/out/fragment-paper-data.mp4"
onevideo qc --video out/fragment-paper-data.mp4
onevideo qc --video out/fragment-paper-data.with-overlays.mp4
onevideo stills --at 0.2,0.55,0.88
```

S3 Pro 使用运行时的 `MANGO_API_KEY`；不需要素材下载。净版与 `.with-overlays.mp4` 分别交付。
