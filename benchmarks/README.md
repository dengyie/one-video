# Frozen OneVideo quality benchmark (v1)

`samples.json` indexes **12 existing 15–40-second ranges** from four public OneVideo example cuts. Full-cut SHA-256s were checked against the original downloads, not web transcodes; no MP4 is checked in. Ranges are source seconds, half-open `[fromSec,toSec)`. The example source checkout is pinned separately; a project reference is not proof that the public cut was compiled from that exact checkout.

| Split | Material | Ranges | Cleared for blind-review distribution |
|---|---|---:|---:|
| dev | SpaceX IPO and motion pilot (Chinese 16:9 factual data/live) | 7 | 0 |
| held-out | Keeper (story) and Promo Demo (live UI) | 5 | 0 |

Keep the two related SpaceX cuts on the same side; use only dev to tune. Hold-out does not yet have a matched finished factual or 9:16 cut: Mixed Source, the portrait Field Journal variant and Postman are pinned as input-only, not counted as playable segments. Do not infer held-out main-track performance from story/UI. Do not edit v1 ranges or move sources between splits after using them; version any changes.

Published per-asset credits are recorded at cut level because we lack time-coded inventories for those versions. They do not clear the complete cut: archive/image credits are distinguishable from unverified narration rights, missing SFX inventories and unattributed procedural music. Public access is not a license. The benchmark is **personal-use only**; an attributed non-commercial license is acceptable but unknowns block distribution. Before reviewing a pair, check source bytes against the frozen SHA-256 and attach a complete rights/attribution record for both exact cuts (including voice and any embedded media), without sharing the internal rights dossier with reviewers.

## Run

`node cli/onevideo.mjs benchmark inventory` prints the frozen segments, rights gaps and label contracts. `node --test tests/benchmark-fixtures.test.mjs tests/benchmark.test.mjs` runs the benchmark suite (Node ≥20, `npm run setup`, system FFmpeg). The fixtures run in the existing CI `npm test` jobs; they use synthetic data or tiny FFmpeg containers and never run the renderer, generate voice, fetch clips or call models.

Each `known-bad.json` entry names its detector, known-bad scope and expected finding/severity. `required` means CI must see the finding; it is not a pass report about real clips. Explicit `not_covered` means no corresponding automated test. A warning can catch a labeled defect without changing the production publication gate.

## Run a blind comparison

1. Create a private pairs JSON: `{ "split":"dev", "seed":"private-randomization-seed", "clearances": [...], "pairs": [...] }`. Each pair is `{ "sampleId":"spacex-ipo-v3:1", "candidate": { "sha256":"…", "scope":{"fromSec":0,"toSec":18}, "clearance":{…} } }`. Each clearance (in `clearances` for baselines, inline for candidates) contains `sha256`, `inventoryComplete: true`, an `evidence` reference to the rights decision, and `assets` with distinct `id`, `license` and `attribution` fields. A missing/uncleared pair is reported separately as `not_covered`.
2. Save the organizer-only output of `node cli/onevideo.mjs benchmark sheets --input pairs.json`. Using its key and verified existing media, prepare the listed intervals under the anonymous filenames in **separate** R1/R2 directories; the same filename can mean the opposite cut across directories. Strip version-revealing metadata and do not give reviewers the key, credits dossier, technical QC or each other's notes. The generator emits JSON only and does not extract, render or publish media. Add `--reviewer R1` or `--reviewer R2` for the matching shareable ballot only.
3. Reviewers each score the seven dimensions 1–5 and cite timestamp/scene evidence. They can prefer A/B or select `no_preference`; blanks stay `not_covered`. Record hard gates in their own fields. Run `node cli/onevideo.mjs benchmark aggregate --input ballots.json` with `{ "key": <organizer key>, "submissions": { "R1": <filled R1 ballot>, "R2": <filled R2 ballot> } }`. Results retain both values/evidence, agreement/disagreement and missing answers after decoding A/B. No composite score or hard-gate override is produced.

## Merge a review package

```sh
node cli/onevideo.mjs benchmark merge --timeline plan/timeline.json --video out/cut.mp4 \
  --review plan/review.json --assets plan/assets.json --audio-manifest path/to/audio-manifest.json \
  --input observations.json
```

Supply only available artifacts. The tool reads local files and emits JSON to stdout. QC contributes technical results only when the byte hashes and existing QC timeline binding match; an unmatched QC is `not_covered`, not an approval. For audio placements use the exact snapshot at `review.audio.path`: both its byte hash and timeline hash must match. Visual assets come from the compiled used-asset map, not unused candidates in the plan. Credits prove only metadata was recorded. Inputs in `observations.json` can include:

- `observations`: entries with `id` (rubric dimension, `hard:<gate>`, `dialogue-intelligibility` or `shot-claim-support`), `reviewer`, `scope` (`scene` or `fromSec`/`toSec`) and `evidence` (timestamped note). For hard gates include `status` (`pass` or `fail`).
- `speechWindows`: entries with interval `scope`, `voiceRmsDbfs`, `backingRmsDbfs` and `source` pointing at aligned post-gain stem measurements. The 12 dB backing-over-voice detection flags extreme level dominance, not actual intelligibility. A passing level proxy does not substitute for blind listening.
- `shotBindings`: entries with `scope`, approved `expected` and independently observed `observed` shot IDs, plus evidence `source`. A match only verifies the supplied identity, not that the shot supports the claim.
- `spokenPronunciations`: entries with `scope`, `expectedText`, `transcript` (string or `{ text, confidence, words }`), optional `lexicon`/`properNouns`, and `source`. Verifies spoken numbers, units, years, proper nouns, lexicon readings and negations; vocal naturalness and emotion remain `not_covered`.

The package is evidence, not a publish approval. Technical checks, viewer judgment and missing coverage are stored separately. No human scores or subject-level baseline measurements are asserted by the fixture suite.
