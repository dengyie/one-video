# 片段验证：雨后观察册

16:9 代码 + 素材样片。三个中性 SVG 均为本夹具原创；场景只从 `plan/assets.json` 获取素材，不依赖外部下载。纯代码版本见 [纸艺／数据样片](../fragment-paper-data)。先核对 `plan/proposal.md`、`plan/intent.json` 和 `plan/script.json`；用预装 Noto CJK 的环境，在本目录运行：

```sh
mkdir -p public/assets
cp media/*.svg public/assets/
onevideo approve proposal
onevideo tts
onevideo music
onevideo sfx
onevideo render --with-overlays --out "$PWD/out/fragment-collage.mp4"
onevideo qc --video out/fragment-collage.mp4
onevideo qc --video out/fragment-collage.with-overlays.mp4
onevideo stills --at 0.2,0.55,0.88
```

S3 Pro 使用运行时的 `MANGO_API_KEY`。净版与 `.with-overlays.mp4` 分别交付。
