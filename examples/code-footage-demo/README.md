# 黄灯在等什么？ / Code + Footage fixture

Neutral Chinese 16:9 sample: street footage, a bright paper evidence board, and a code-drawn closing character. Work in a copy; media preparation updates the local asset manifest. Needs Node, curl, FFmpeg with the `librsvg` decoder, a Chinese font (Noto Sans/Serif CJK SC), and the Fish relay credential in `MANGO_API_KEY`.

```sh
cp -R examples/code-footage-demo /path/to/work/code-footage-demo
cd /path/to/work/code-footage-demo
node prepare.mjs
onevideo approve proposal
onevideo approve script
onevideo tts
onevideo music --sfx whoosh-soft
onevideo timeline
onevideo preview
onevideo approve preview
onevideo render --with-overlays
onevideo qc
```

The first MP4 is the clean master; the `.with-overlays.mp4` variant adds captions (no watermark is configured). Both retain the corner field note as picture graphics. This is a pre-authored fixture, not a tracked production; a blank `--pipeline code-footage` project starts with the tracked materials step instead.

### Offscreen attribution

Footage: [Intersection Pie-IX-Sherbrooke](https://commons.wikimedia.org/wiki/File:Intersection_Pie-IX-Sherbrooke.webm) by Thomas1313 and [An intersection with traffic in Chiang Mai](https://commons.wikimedia.org/wiki/File:A_intersection_with_traffic_in_Chiang_Mai,_Thailand.ogv) by Amada44, both [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The fixture uses muted excerpts, re-encodes them and reframes them in the edit. The prepared footage derivatives are available on the same terms. The signal cutout is drawn for this fixture and is not street footage.
