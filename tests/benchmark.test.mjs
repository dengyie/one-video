import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { aggregateBlindReviews, dimensions, inventory, makeBlindSheets, sha256 } from "../cli/lib/review/benchmark-ballots.mjs";
import { mergeBenchmarkEvidence } from "../cli/lib/review/benchmark-evidence.mjs";

const cli = fileURLToPath(new URL("../cli/onevideo.mjs", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../benchmarks/samples.json", import.meta.url)));
const segments = inventory(manifest);
const summarize = (samples) => Object.fromEntries(["dev", "held-out"].map((split) =>
  [split, samples.filter((s) => s.split === split).length]));

test("benchmark inventory freezes real ranges and holds related cuts in one split", () => {
  const response = JSON.parse(execFileSync(process.execPath, [cli, "benchmark", "inventory"]));
  assert.deepEqual(response.segments, segments);
  assert.deepEqual(summarize(segments), { dev: 7, "held-out": 5 });
  const groups = new Map();
  for (const entry of segments) {
    const { id, source, group, split, sha256, videoEndSec, scope: { fromSec, toSec } } = entry;
    assert.ok(id && source.startsWith("https:"));
    assert.match(sha256, /^[a-f0-9]{64}$/);
    assert.ok(fromSec >= 0 && toSec <= videoEndSec && toSec - fromSec >= 15 && toSec - fromSec <= 40);
    assert.ok(entry.rights.length > 0);
    if (entry.rights.some(({ license, attribution }) => !license || !attribution)) {
      assert.equal(entry.eligibility, "not_covered");
      assert.ok(entry.reason);
    }
    if (groups.has(group)) assert.equal(groups.get(group), split);
    groups.set(group, split);
  }
  assert.equal(manifest.inputOnly.find(({ aspect }) => aspect === "9:16").eligibility, "not_covered");
});

const clearance = (sha256) => ({
  sha256, inventoryComplete: true, evidence: "synthetic rights record for testing",
  assets: [{ id: "voice", license: "CC BY-NC 4.0", attribution: "Synthetic creator" }],
});
const pairs = segments.filter(({ split }) => split === "dev").map(({ id }, i) => {
  const digest = sha256(`synthetic alternate ${i}`);
  return { sampleId: id, candidate: { sha256: digest, scope: { fromSec: 0, toSec: 18 }, clearance: clearance(digest) } };
});
const selection = { split: "dev", seed: "fixed private seed", pairs,
  clearances: [...new Set(segments.filter(({ split }) => split === "dev").map((s) => s.sha256))].map(clearance) };

test("sheets withhold uncleared cuts and blind rights-cleared trials for two reviewers", () => {
  const denied = makeBlindSheets(manifest, { ...selection, clearances: [] });
  assert.equal(denied.excluded.length, 7);
  assert.ok(denied.excluded.every(({ status }) => status === "not_covered"));
  assert.deepEqual(denied.sheets.R1.trials, []);
  assert.throws(() => makeBlindSheets(manifest, { ...selection, split: "held-out" }), /not in the requested split/);
  const first = makeBlindSheets(manifest, selection);
  assert.deepEqual(first, makeBlindSheets(manifest, selection));
  assert.deepEqual(first, makeBlindSheets(manifest, { ...selection, pairs: pairs.toReversed() }));
  assert.equal(first.sheets.R1.trials.length, 7);
  assert.equal(first.sheets.R2.trials.length, 7);
  assert.notDeepEqual(first.sheets.R1.trials.map(({ id }) => id), first.sheets.R2.trials.map(({ id }) => id));
  for (const { id, sides } of first.sheets.R1.trials) {
    assert.notEqual(first.key.R1[id].assignments.A, first.key.R2[id].assignments.A);
    assert.deepEqual(Object.keys(sides.A.scores), Object.keys(dimensions));
    assert.match(sides.A.media, /^[a-f0-9]+-A\.mp4$/);
  }
  assert.doesNotMatch(JSON.stringify(first.sheets), /spacex|candidate|baseline|sha256|fixed private seed/);
});

test("changing a media interval invalidates ballots for the previous trial", () => {
  const [pair] = pairs;
  const original = makeBlindSheets(manifest, { ...selection, pairs: [pair] });
  const edited = makeBlindSheets(manifest, { ...selection, pairs: [
    { ...pair, candidate: { ...pair.candidate, scope: { fromSec: 1, toSec: 19 } } },
  ] });
  assert.throws(() => aggregateBlindReviews(edited.key, { R1: original.sheets.R1 }), /Unknown or duplicate review trial/);
});

test("aggregation decodes A/B, keeps disagreements and never treats empty answers as pass", () => {
  const { sheets, key } = makeBlindSheets(manifest, selection);
  const { id } = sheets.R1.trials[0];
  const vote = (reviewer, score, status) => {
    const trial = sheets[reviewer].trials.find((entry) => entry.id === id);
    const side = key[reviewer][id].assignments.A === "baseline" ? "A" : "B";
    trial.preference = reviewer === "R1" ? side : "no_preference";
    trial.preferenceEvidence = "0:02: the first fact is legible.";
    trial.sides[side].scores.script = { score, evidence: "0:06: main question is clear." };
    trial.sides[side].hard.facts = { status, evidence: "0:09: compare fact to source." };
    return { reviewer, trials: [trial] };
  };
  const R1 = vote("R1", 3, "fail"), R2 = vote("R2", 4, "pass");
  const [result] = aggregateBlindReviews(key, { R1, R2 }).filter((entry) => entry.id === id);
  assert.equal(result.preference.status, "disagreement");
  assert.deepEqual(result.preference.values.map((entry) => entry.status), ["baseline", "no_preference"]);
  assert.equal(result.variants.baseline.hard.facts.status, "disagreement");
  assert.equal(result.variants.baseline.dimensions.script.status, "disagreement");
  assert.equal(result.variants.candidate.dimensions.script.status, "not_covered");
  assert.equal(aggregateBlindReviews(key, { R1 }).find((e) => e.id === id).preference.status, "not_covered");
  R1.trials[0].preferenceEvidence = "";
  assert.throws(() => aggregateBlindReviews(key, { R1, R2 }), /needs a valid rating\/status and evidence/);
});

test("blank answers leave the rest of the ballot intact", () => {
  const { key, sheets } = makeBlindSheets(manifest, { ...selection, pairs: pairs.slice(0, 1) });
  const [trial] = sheets.R1.trials;
  const variant = key.R1[trial.id].assignments.A;
  trial.preference = "";
  trial.sides.A.scores.script = { score: "", evidence: "" };
  trial.sides.A.scores.captions = "";
  trial.sides.A.scores.image = { evidence: "" };
  trial.sides.A.scores.pacing = { score: 4, evidence: "0:06: first reveal lands with the narration." };
  trial.sides.A.hard.facts = { status: " ", evidence: "" };
  const [result] = aggregateBlindReviews(key, { R1: sheets.R1 });
  const { dimensions, hard } = result.variants[variant];
  for (const entry of [result.preference, dimensions.script, dimensions.captions, dimensions.image, hard.facts]) {
    assert.deepEqual(entry.values[0], { status: "not_covered" });
  }
  assert.equal(dimensions.pacing.values[0].score, 4);
});

test("malformed nonblank score and hard gate entries are rejected rather than treated as missing", () => {
  const { key, sheets } = makeBlindSheets(manifest, { ...selection, pairs: pairs.slice(0, 1) });
  for (const [section, field, invalid] of [["scores", "script", 4], ["hard", "facts", "fail"], ["scores", "image", []]]) {
    const ballot = structuredClone(sheets.R1);
    ballot.trials[0].sides.A[section][field] = invalid;
    assert.throws(() => aggregateBlindReviews(key, { R1: ballot }), /needs a valid rating\/status and evidence/);
  }
});

test("evidence joins verified QC, scoped used assets, real metrics and independent viewer records", () => {
  const timeline = { duration: 3, fps: 30, width: 1920, height: 1080,
    scenes: [{ id: "intro", start: 0, duration: 3, props: { asset: "show" } }],
    assets: { show: { src: "media/show.png" } } };
  const audioManifest = { cutHash: sha256(JSON.stringify(timeline)), sampleRate: 48000,
    tracks: [{ role: "sfx", assets: [{ assetId: "sfx-1", path: "public/hit.wav" }, { assetId: "unused" }],
      placements: [{ sourceId: "sfx-1", startSample: 0, endSample: 24000, gain: 0.25 }] }] };
  const timelineSha256 = sha256(JSON.stringify(timeline)), videoSha256 = sha256("cut");
  const audioManifestSha256 = sha256(JSON.stringify(audioManifest, null, 2) + "\n");
  const review = { subject: { timeline: timelineSha256, sha256: videoSha256 }, probe: { fps: 30, audioCodec: "aac" },
    audio: { sha256: audioManifestSha256 },
    loudness: { integrated: -16, truePeak: -1.5 },
    checks: [{ id: "fps", status: "pass", detail: "30 fps" }, { id: "silence-in-narration", status: "pass", detail: "no narration scheduled" },
      { id: "black-frames", status: "fail", detail: "1–2s" }],
    evidence: { timelineMatches: true, findings: [{ id: "black-frames", scene: "intro", fromFrame: 30, toFrameExclusive: 60,
      evidence: [{ file: "finding.jpg" }] }] } };
  const assets = { items: [{ id: "show", file: "media/show.png", license: "CC BY-NC 4.0", author: "Creator" },
    { id: "planned-only", file: "media/not-used.png", license: "CC0", author: "Creator" }] };
  const observations = [{ id: "hard:legibility", reviewer: "R1", scope: { scene: "intro" }, status: "fail", evidence: "Chart text hidden." }];
  const input = { timeline, timelineSha256, videoSha256, review, assets, audioManifest, audioManifestSha256, observations };
  const merged = mergeBenchmarkEvidence(input);
  const item = (ledger, id) => merged[ledger].find((entry) => entry.id === id);
  assert.equal(merged.subject.matches, true);
  assert.deepEqual(merged.probe, review.probe);
  assert.deepEqual(merged.audio.measurements, review.loudness);
  assert.deepEqual(merged.usedAssets.map(({ id }) => id), ["show", "sfx-1"]);
  assert.deepEqual(merged.usedAssets[1].scopes, [{ fromSec: 0, toSec: 0.5 }]);
  assert.deepEqual(merged.technical.filter(({ id }) => id === "asset-rights").map(({ status }) => status), ["recorded", "not_covered"]);
  assert.equal(item("technical", "fps").status, "pass");
  assert.equal(item("technical", "silence-in-narration").status, "not_covered");
  assert.equal(item("technical", "caption-overflow").status, "not_covered");
  assert.deepEqual(item("technical", "black-frames").intervals[0].scope, { scene: "intro", fromSec: 1, toSec: 2 });
  assert.equal(item("human", "hard:legibility").status, "fail");
  assert.equal(item("human", "shot-claim-support").status, "not_covered");
  const mismatched = mergeBenchmarkEvidence({ ...input, videoSha256: sha256("different cut"), audioManifest: { ...audioManifest, cutHash: "stale" } });
  assert.equal(mismatched.subject.matches, false);
  assert.equal(mismatched.probe, null);
  assert.equal(mismatched.technical.find(({ id }) => id === "fps").status, "not_covered");
  assert.deepEqual(mismatched.usedAssets.map(({ id }) => id), ["show"]);

  const laterManifest = structuredClone(audioManifest);
  laterManifest.tracks[0].assets[0].path = "public/replacement.wav";
  for (const digest of [undefined, sha256(JSON.stringify(laterManifest, null, 2) + "\n")]) {
    const staleAudio = mergeBenchmarkEvidence({ ...input, audioManifest: laterManifest, audioManifestSha256: digest });
    assert.equal(staleAudio.audio.manifestMatchesTimeline, true);
    assert.deepEqual(staleAudio.usedAssets.map(({ id }) => id), ["show"]);
    assert.equal(staleAudio.technical.find(({ id }) => id === "audio-asset-inventory").status, "not_covered");
  }
});

test("unmuted media outside the stems manifest leaves a scene-scoped audio inventory gap", () => {
  const timeline = { duration: 4, scenes: [
    { id: "unmuted", type: "media", props: { asset: "clip", muted: false } },
    { id: "muted", type: "media", props: { asset: "clip" } },
    { id: "sequence", type: "media", props: { asset: "sequence", muted: false } },
    { id: "footage", type: "footage", props: { asset: "clip", muted: false } },
  ], assets: { clip: { kind: "video", src: "clip.mp4" },
    sequence: { kind: "video", src: "sequence.mp4", seq: "frames", frames: 12 } } };
  const audioManifest = { cutHash: sha256(JSON.stringify(timeline)), tracks: [] };
  const timelineSha256 = sha256("timeline"), videoSha256 = sha256("delivery");
  const audioManifestSha256 = sha256(JSON.stringify(audioManifest, null, 2) + "\n");
  const review = { subject: { sha256: videoSha256, timeline: timelineSha256 },
    evidence: { timelineMatches: true }, audio: { sha256: audioManifestSha256 } };
  const { technical } = mergeBenchmarkEvidence({ timeline, timelineSha256, videoSha256,
    audioManifest, audioManifestSha256, review });
  const gaps = technical.filter(({ id }) => id === "audio-asset-inventory");
  assert.deepEqual(gaps.map(({ status, scope, evidence }) => ({ status, scope, evidence })), [
    { status: "not_covered", scope: { scene: "unmuted" }, evidence: [{ assetId: "clip", path: "clip.mp4" }] },
  ]);
});

test("a scene asset reused as a watermark is scoped to the full cut", () => {
  const timeline = { duration: 9, watermark: { logo: "brand" },
    scenes: [{ id: "intro", overlays: [{ asset: "brand" }, { asset: "picture" }] }, { id: "outro" }],
    assets: { brand: { src: "brand.png" }, picture: { src: "picture.png" } } };
  const { usedAssets, technical } = mergeBenchmarkEvidence({ timeline });
  assert.deepEqual(usedAssets.map(({ scopes }) => scopes), [[{ fromSec: 0, toSec: 9 }], [{ scene: "intro" }]]);
  assert.deepEqual(technical.filter(({ id }) => id === "asset-rights").map(({ scope }) => scope),
    [{ fromSec: 0, toSec: 9 }, { scene: "intro" }]);
});
