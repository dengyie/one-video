# Shot source fixture: a prism and white light

The same 12-second footage scene shows source precedence and two cuts:

| Time | Selected source |
| --- | --- |
| 0 s | Local footage |
| 4 s | AI image (the requested footage is absent, so the project fallback order applies) |
| 8 s | AI video (the shot explicitly selects it; the fixture uses deterministic local image animation) |

Copy the example to a working directory. The source clip is [Newton's Prism Experiment](https://commons.wikimedia.org/wiki/File:01_Physics_02_Newton%27s_Prism_Experiment.webm) (CC BY 3.0; Learn Hub per the Commons file), trimmed and brightened:

```sh
mkdir -p public/assets
curl -fL 'https://upload.wikimedia.org/wikipedia/commons/a/a2/01_Physics_02_Newton%27s_Prism_Experiment.webm' -o prism-source.webm
ffmpeg -ss 156 -i prism-source.webm -t 4.5 -an -vf 'eq=brightness=0.10:saturation=1.2' -r 30 -c:v libx264 -pix_fmt yuv420p public/assets/optics-loop.mp4
onevideo assets shot-sources
onevideo tts
onevideo music
onevideo validate --need-timings
onevideo render --with-overlays --out "$PWD/out/prism.mp4"
```

With the relay credentials in the environment, the render writes `out/prism.mp4` (clean) and `out/prism.with-overlays.mp4` (captioned). See the [pipeline guide](../../references/pipelines/shot-visual-sources.md) for source providers and offline caching.
