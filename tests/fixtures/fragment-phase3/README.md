# Where does rain go? / 雨水去哪里？

A neutral, entirely drawn acceptance fixture for four fragments. It uses a single narration voice, bright themes, layered visuals, an original four-section score at 120 BPM, two picture crossfades and a wipe, and a chapter card on the turn. The clean master keeps the chapter card; the optional captioned cut adds only subtitles.

```sh
node tests/fixtures/fragment-phase3/create.mjs /path/to/new/project
cd /path/to/new/project
onevideo approve blueprint
onevideo approve storyboard
onevideo tts                      # Fish S3 Pro relay; requires MANGO_API_KEY
onevideo bgm
onevideo timeline
onevideo render --with-overlays --out "$PWD/out/fragment-phase3.mp4"
onevideo qc --video "$PWD/out/fragment-phase3.mp4"
```

The creator script writes the small neutral project and generates the original source WAV tracks locally; no media download is required. The AAC and per-stem WAV checks are in the render's `.mp4.stems/stems.json`, including the 15–23 dB pause-bed target. Review cut boundaries at the fragment `from` frames in `plan/timeline.json`; the chapter card starts at the turn's boundary.
