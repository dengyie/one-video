# Narration entries, entry density, and chapter styles

## Measured entries

Set `"narrationEntries": true` and `"tts": { "wordTiming": true }` in
`onevideo.json` (merge with existing TTS options), then run `onevideo tts` to
prepare word timings. Set `narrationTerm` on a canvas item, tableau element, or
overlay to bind that visual to the first matching measured onset in its scene.
Use the term as written in the narration, e.g. `"narrationTerm": "联机线"`.
The compiler matches across adjacent measured tokens on the same line, ignoring
case and width differences. Punctuation and spaces both separate Latin words:
`AI、VR` matches `AI VR`, not `AIVR`. A period between digits stays part of the
number; an ASCII comma does so only when followed by exactly three digits,
as in `1,000`. Full-width commas and ideographic commas always separate tokens.
Adjacent Chinese tokens can still match a
term without spaces. A term must start at a measured token onset. There is no
lead or music beat snap.

An explicit `at` or `cue` wins. Already-present inherited items do not re-enter.
Missing, unverified or estimated matches retain the default entrance and produce
a timeline warning; use an explicit manual cue if measured timing is unavailable.
This does not synthesize audio or change captions. Existing projects are unaffected
unless enabled.

## Entry-density QC

Set `"gates": { "elementDensity": true }` and run `onevideo validate` or
`onevideo timeline` after preparing narration. The `element-density` gate reports
unique entrance frames, median gap between entries (1.2–1.6 s reference band)
and gaps longer than 3 s, including opening and trailing gaps. Scene edges are
not extra median samples. A fresh scene counts as one entry; a continuing
canvas/tableau does not. The gate counts compiled canvas/tableau entrances,
content overlays and selected built-in staggered reveals. It is a timing check,
not a pixel detector: overlapping entries on one frame count once, and it
does not measure occlusion or whether an item is in frame. Camera moves,
exits, motion accents, morphs and background loops do not count as entrances.

## Chapter style

Set `"chapterStyle": "bright-paper"` or `"bright-play"` on the scene carrying
a scripted or storyboard `chapter` marker. This sets its visual palette,
backdrop, typography, title layout, motion pace and default transitions through
the rest of the chapter. The next chapter without a preset returns to the
project theme. Explicit scene settings still apply; captions, watermark and
film-wide finishing stay independent.
