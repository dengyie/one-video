# 小芽的表演练习 / Mascot performance

A neutral, pure-code animation fixture. The first scene waves and thinks; the second shrugs, hops, points, and winks. The character's mouth follows the real narration and closes in the gaps between lines. No external visual assets are needed.

After running `npm run setup` at the repository root, copy this folder to a workspace. From the copy, with `onevideo` on PATH and `MANGO_API_KEY` available in the environment:

```sh
onevideo tts
onevideo music --duration 12
onevideo render --with-overlays --out "$PWD/mascot-performance.mp4"
```

The first MP4 is the clean master; `mascot-performance.with-overlays.mp4` adds captions. See the [motion pipeline](../../references/pipelines/motion.md) for the authoring contract and fallback behavior.
