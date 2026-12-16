# 代码＋素材 / Code + Footage

This is a separate editorial pipeline, not a variant of the pure-code world. Its reference is 《西方医药巨头为何纷纷抛弃研发新抗生素？》. Borrow its switches between annotated footage, object-led evidence boards and paper explanations; do not borrow the dark backgrounds, source captions or channel logo.

## Authoring contract

1. Select `onevideo init <dir> --pipeline code-footage`. Blank projects start in the tracked [upstream workflow](upstream.md). Collect material first (`onevideo upstream materials run --import <manifest.json>`), keeping candidates, provenance and trim decisions offscreen. A human reviews the exact script before synthesis or production. For an existing project migrating to this type, opt into tracking via `upstream: { "version": 1, "projectId": "<stable-id>" }`.
2. Alternate material-led shots with at least one authored visual explanation. Use `footage` for short, purposeful B-roll at roughly two seconds per shot, and `header: { "variant": "field-note", "title": "place or shot", "subtitle": "date or context" }` for a readable corner chip when it helps. A chip describes the image, not its attribution. Use `media`, `photo-stack` or `sticker` with a transparent cutout for still material. Preserve provenance and licensing in the asset ledger, not in picture.
3. Compose the explanation on bright paper with `canvas` links, `timeline`, a chart or `tableau`; tracked storyboards can use cue-timed evidence `bullets` for qualitative claims. Labels, stamps, arrows and character actions should arrive on the phrase they explain. Use `chapterStyle` with a chapter marker for an optional bright change of palette. Author background, content, animation and FX separately via the existing layers contract; keep the background quiet and direct motion into objects and annotations.
4. The pre-compose gate requires a real image/video asset reference in picture and an authored explanatory visual rather than footage + text alone. Reuse the measured rhythm gate with a tighter three-second gap budget. Aim for a new, meaningful change about every 1–2 seconds; continuous low-amplitude motion isn't a cut or reveal.
5. Use the normal audio pipeline: Fish S3 Pro narration on Mango's relay, a continuous music bed and selective accents tied to cuts/reveals. Check per-stem and finished loudness, captions and picture independently. Render the clean master by default and request `--with-overlays` for an optional captioned composite; leave watermark unset.

## Boundaries and acceptance

The pipeline supplies editorial defaults and a plan gate. It does not change timing, asset decoding, layering, captions or mixing contracts, and does not automatically source or cut clips. The corner note is editorial picture graphics, retained in both exports. The neutral fixture should show actual footage intercut with a paper explanation and publish no source marks in picture; inspect representative frames from both exports and measure all audio stems.
