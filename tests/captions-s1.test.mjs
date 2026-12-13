import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { narrationLineKey } from "../cli/lib/audio/narration.mjs";
import { parseExternalCaptions } from "../cli/lib/captions/import.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { previewInputs } from "../cli/lib/core/preview-inputs.mjs";
import { writeJson } from "../cli/lib/core/project.mjs";
import { buildPublishKit } from "../cli/lib/publish/kit.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { alignWordTiming, wordTimingConfig } from "../cli/lib/voice/word-timing.mjs";
import { sourceCaptionVisible, translationCaptionVisible } from "../shared/caption-timing.mjs";
import { deviceCaptionSlot, hardCaptionBox } from "../shared/safe-layout.mjs";
import { buildFixture } from "./fixtures/captions-s0/fixture.mjs";

const aspects = ["16:9", "9:16"];
const g4 = { provider: "transcript", minConfidence: 0.6, minCoverage: 0.5 };
const primary = ({ captions }) => [toSrt(captions.items), toVtt(captions.items)];
const canonical = ({ captions }) => captions.items.map(({ text, start, end }) => ({ text, start, end }));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-captions-s1-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { inputs, manifest } = buildFixture(root);
  return {
    root, inputs, manifest,
    compile({ aspect = "16:9", captions, tts, storyboard = inputs.storyboard, timings = inputs.timings } = {}) {
      return compileTimeline({ ...inputs, storyboard, timings, config: {
        name: "captions-s1", fps: manifest.fps, aspect, captions: { style: "word-cards", ...captions }, tts,
      } });
    },
  };
}

function accepted(result) {
  assert.deepEqual(result.errors, []);
  assert.equal(result.timeline.version, 1);
  return result.timeline;
}

function wordReport(f, { omit = [], confidence = 0.98, minCoverage = g4.minCoverage } = {}) {
  const timings = structuredClone(f.inputs.timings);
  const take = timings.scenes.narrated;
  const words = take.lines.flatMap(({ words }) => words).filter((_, i) => !omit.includes(i))
    .map((word) => ({ ...word, confidence }));
  for (const line of take.lines) delete line.words;
  take.wordTiming = {
    wavSha256: f.manifest.inputs[0].sha256, linesKey: narrationLineKey(take.lines),
    lines: alignWordTiming(take.lines, { words, confidence, wordTimingSource: "measured-asr" },
      wordTimingConfig({ tts: { wordTiming: { ...g4, minCoverage } } })),
  };
  return timings;
}

test("S1 full, partial and rejected word alignment do not change canonical exports", (t) => {
  const f = fixture(t);
  const full = wordReport(f);
  const partial = wordReport(f, { omit: [3] });
  const low = wordReport(f, { confidence: 0.4 });
  const below = wordReport(f, { omit: [3], minCoverage: 1 });
  const missing = structuredClone(full);
  delete missing.scenes.narrated.wordTiming;
  for (const aspect of aspects) {
    const compile = (timings) => accepted(f.compile({ aspect, timings, tts: { wordTiming: g4 } }));
    const estimated = compile(missing);
    const expected = primary(estimated);
    for (const [name, timings, status, sources, reason] of [
      ["missing", missing, "not-covered", ["estimated"], "no-asr-analysis"],
      ["full", full, "measured", ["measured-asr"]],
      ["partial", partial, "partial", ["estimated", "measured-asr"]],
      ["low confidence", low, "not-covered", ["estimated"], "low-transcript-confidence"],
      ["below coverage", below, "not-covered", ["estimated"], "insufficient-confident-match"],
    ]) {
      const timeline = compile(timings);
      const item = timeline.captions.items[0];
      const label = `${aspect}: ${name}`;
      assert.equal(item.wordTiming.status, status, label);
      assert.equal(item.wordTiming.reason, reason, label);
      assert.deepEqual([...new Set(item.words.map(({ timingSource }) => timingSource))].sort(), sources, label);
      assert.equal(item.words.map(({ text }) => text).join(""), item.text, label);
      if (reason) assert.deepEqual(item.words, estimated.captions.items[0].words, label);
      if (status === "partial") assert.ok(item.wordTiming.coverage >= g4.minCoverage && item.wordTiming.coverage < 1);
      if (status === "measured") assert.deepEqual(item.words.map(({ startMs, endMs }) => [startMs, endMs]),
        f.manifest.scenes[0].lines[0].words.map(([, start, end]) => [start, end]), label);
      assert.deepEqual(primary(timeline), expected, label);
    }
  }
});

test("S1 ignores a stale word report when WAV bytes or canonical line table change", (t) => {
  const f = fixture(t);
  const timings = wordReport(f);
  const tts = { wordTiming: g4 };
  const baseline = accepted(f.compile({ timings, tts }));
  assert.equal(baseline.captions.items[0].wordTiming.status, "measured");
  const verify = (input) => {
    const fresh = structuredClone(input);
    delete fresh.scenes.narrated.wordTiming;
    const estimated = accepted(f.compile({ timings: fresh, tts }));
    const stale = accepted(f.compile({ timings: input, tts }));
    for (const [i, item] of stale.captions.items.entries()) {
      assert.deepEqual(item.wordTiming, { status: "not-covered", coverage: 0, reason: "stale-asr-analysis" });
      assert.deepEqual(item.words, estimated.captions.items[i].words);
    }
    assert.deepEqual(primary(stale), primary(estimated));
    return stale;
  };
  const changed = structuredClone(timings);
  changed.scenes.narrated.lines[0].text += "附注。";
  assert.match(verify(changed).captions.items[0].text, /附注。$/u);
  const path = join(f.root, f.manifest.inputs[0].file);
  const wav = readFileSync(path);
  wav.writeInt16LE(5999, 44 + 200 * 8 * 2);
  writeFileSync(path, wav);
  assert.notEqual(fileSha256(path), timings.scenes.narrated.wordTiming.wavSha256);
  assert.deepEqual(primary(verify(timings)), primary(baseline));
});

test("S1 external SRT and VTT offset clocks replace only canonical captions even with G4 active", (t) => {
  const f = fixture(t);
  const timings = wordReport(f);
  const tts = { wordTiming: g4 };
  const base = accepted(f.compile({ timings, tts }));
  assert.equal(base.captions.items[0].wordTiming.status, "measured");
  const cues = [{ start: 0.25, end: 0.75, text: "External\n字幕" }];
  for (const [format, serialize] of [["srt", toSrt], ["vtt", toVtt]]) {
    const file = `external.${format}`;
    const path = join(f.root, file);
    writeFileSync(path, serialize(cues));
    for (const [external, scene, start, end, clock] of [
      [{ file, offsetMs: 250 }, "narrated", 0.5, 1, "edit"],
      [{ file, scene: "silent", offsetMs: -250 }, "silent", 4, 4.5, "scene"],
    ]) {
      const result = accepted(f.compile({ captions: { external }, timings, tts }));
      assert.deepEqual(result.captions.source, {
        kind: "external", file, format, sha256: fileSha256(path), clock,
        offsetMs: external.offsetMs, ...(clock === "scene" && { scene }),
      });
      assert.deepEqual(result.captions.items, [{
        scene, text: cues[0].text, start, end, externalCue: 1, style: "line",
      }]);
      assert.deepEqual(result.narration, base.narration);
      assert.deepEqual(result.scenes, base.scenes);
      writeJson(join(f.root, "plan/timeline.json"), result);
      assert.equal(previewInputs(f.root, result)[file], result.captions.source.sha256);
      writeFileSync(path, serialize([{ ...cues[0], text: "Wrong revision" }]));
      assert.throws(() => previewInputs(f.root, result), /external captions changed after the timeline was compiled/);
      writeFileSync(path, serialize(cues));
    }
  }
});

test("S1 invalid external intervals fail atomically instead of falling back to narration", (t) => {
  const f = fixture(t);
  const file = "invalid.srt";
  const timings = wordReport(f);
  const valid = { start: 0.25, end: 1, text: "Valid" };
  for (const [other, options, error] of [
    [{ start: 3.9, end: 4.1 }, {}, /cue 2: crosses a scene boundary/],
    [{ start: 4.5, end: 5 }, { offsetMs: 5 }, /cue 2: outside the edit after offset/],
    [{ start: 0.75, end: 1.5 }, {}, /cue 2: overlaps cue 1/],
    [{ start: 2, end: 1.9 }, {}, /cue 2: invalid timestamp or non-positive interval/],
  ]) {
    writeFileSync(join(f.root, file), toSrt([valid, { ...other, text: "Invalid" }]));
    const { timeline, errors } = f.compile({ timings, tts: { wordTiming: g4 }, captions: { external: { file, ...options } } });
    assert.equal(errors.length, 1);
    assert.match(errors[0], error);
    assert.deepEqual(timeline.captions.items, []);
    assert.equal(timeline.captions.source, undefined);
  }
});

const publish = (timeline) => buildPublishKit({ timeline, config: { publish: { exportAss: true } }, script: {} });
const parseSoft = (bytes, format) => parseExternalCaptions(bytes, format).map(({ text, startMs, endMs }) =>
  ({ text, start: startMs / 1000, end: endMs / 1000 }));
const assEvents = (bytes, layer) => bytes.split("\n").filter((line) => line.startsWith("Dialogue: " + layer + ","))
  .map((line) => {
    const [, start, end, ...body] = line.split(",");
    return { start, end, body: body.slice(6).join(",") };
  });

test("S1 publish kit cross-checks canonical milliseconds, ASS half-up rounding, escaping and degradation", (t) => {
  const f = fixture(t);
  const timings = structuredClone(f.inputs.timings);
  const lines = [
    { text: String.raw`NASA {A}\N` + "\n" + "下一行。", start: 0.005, end: 0.006 },
    { text: "Apollo 11", start: 1.005, end: 1.025 },
    { text: "返航！", start: 2.004, end: 2.055 },
  ];
  timings.scenes.narrated.lines = lines;
  const storyboard = structuredClone(f.inputs.storyboard);
  Object.assign(storyboard.scenes[0], {
    captionEmphasis: ["NASA"],
    cues: { first: 0.005, second: 1.005, third: 2.004 },
    captionCues: { first: { style: "karaoke" }, second: { style: "kinetic" }, third: { style: "word-cards" } },
  });
  const timeline = accepted(f.compile({ timings, storyboard, captions: { style: "line", preset: "archive-strip", gradient: true } }));
  assert.deepEqual(canonical(timeline), lines);
  assert.deepEqual(timeline.captions.items.map(({ style }) => style), ["karaoke", "kinetic", "word-cards"]);
  const { files, publish: metadata } = publish(timeline);
  const srtTimes = ["00:00:00,005 --> 00:00:00,006", "00:00:01,005 --> 00:00:01,025", "00:00:02,004 --> 00:00:02,055"];
  assert.deepEqual(files["captions.srt"].split("\n").filter((line) => line.includes("-->")), srtTimes);
  assert.deepEqual(files["captions.vtt"].split("\n").filter((line) => line.includes("-->")),
    srtTimes.map((line) => line.replaceAll(",", ".")));
  assert.deepEqual(parseSoft(files["captions.srt"], "srt"), lines);
  assert.deepEqual(parseSoft(files["captions.vtt"], "vtt"), lines);

  const ass = files["captions.ass"];
  const textEvents = assEvents(ass, 1);
  const intervals = [["0:00:00.01", "0:00:00.02"], ["0:00:01.01", "0:00:01.03"], ["0:00:02.00", "0:00:02.06"]];
  assert.deepEqual(textEvents.map(({ start, end }) => [start, end]), intervals);
  assert.deepEqual(assEvents(ass, 0).map(({ start, end }) => [start, end]), intervals);
  assert.ok(textEvents[0].body.includes(String.raw`{\b800\1c&H77DFFF&}NASA{\b600\1c&HFFFFFF&}`));
  assert.ok(textEvents[0].body.endsWith("\\{A\\}\\\u2060N\\N下一行。"));
  assert.equal(metadata.ass.source.cues, lines.length);
  for (const style of ["karaoke", "kinetic", "word-cards"]) {
    assert.ok(metadata.ass.source.degradations.includes(
      style + ": exported as a static full line without animation, reading highlights or word cards"));
  }
  assert.ok(metadata.ass.source.degradations.includes("caption gradient plates are exported as a solid plate"));
  assert.ok(assEvents(ass, 0).every(({ body }) => body.includes(String.raw`\1c&H0E243A&`)));
});

const bilingual = { sourceLanguage: "zh-cn", translationLanguage: "en", exportTranslation: true };
const timedTranslations = (timeline) => timeline.captions.items.map(({ text, start, end }, index) => ({
  line: index + 1, source: text, start, end, origin: "machine",
  ...(index === 0
    ? { text: "NASA recorded the landing on July 20, 1969.", shortText: "Landing" }
    : { text: "A translation far too long for this short cue", shortText: "Apollo 11." }),
}));

function translationsBoard(f, aspect, entries, anchor) {
  const storyboard = structuredClone(f.inputs.storyboard);
  const scene = storyboard.scenes[0];
  scene.captionTranslations = { [aspect]: entries.map(({ start, end, ...entry }) => entry) };
  if (anchor !== undefined) scene.captionY = { [aspect]: anchor };
  return storyboard;
}

const flattenRows = (rows) => rows?.join(" ").replace(/\s+/gu, " ").trim();
const cps = (text, start, end) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)]
  .filter(({ segment }) => /\S/u.test(segment)).length / (end - start);

test("S1 bilingual burn-in uses full or short text while all optional tracks keep full machine translations", (t) => {
  const f = fixture(t);
  for (const aspect of aspects) {
    const base = accepted(f.compile({ aspect }));
    const entries = timedTranslations(base);
    assert.ok(cps(entries[0].text, entries[0].start, entries[0].end) <= 17);
    assert.ok(cps(entries[1].text, entries[1].start, entries[1].end) > 17);
    assert.ok(cps(entries[1].shortText, entries[1].start, entries[1].end) <= 17);
    const variants = [
      { config: bilingual, visibleSource: true, visibleTranslations: [entries[0].text, entries[1].shortText] },
      { config: { ...bilingual, sourceBurnIn: false }, visibleSource: false, visibleTranslations: [entries[0].text, entries[1].shortText] },
      { config: { ...bilingual, translationBurnIn: false }, visibleSource: true, visibleTranslations: [undefined, undefined] },
      { config: bilingual, anchor: 0.995, visibleSource: true, visibleTranslations: [undefined, undefined] },
    ];
    const expectedTranslation = entries.map(({ start, end, text }) => ({ start, end, text }));
    for (const { config, anchor, visibleSource, visibleTranslations } of variants) {
      const storyboard = translationsBoard(f, aspect, entries, anchor);
      const tl = accepted(f.compile({ aspect, storyboard, captions: { bilingual: config, preset: "documentary-bar" } }));
      assert.deepEqual(primary(tl), primary(base));
      assert.equal(sourceCaptionVisible(tl.captions), visibleSource);
      const { width, height } = tl;
      const portrait = aspect === "9:16";
      const slot = deviceCaptionSlot(height, Math.min(width, height) / 1080, portrait);
      for (const [i, item] of tl.captions.items.entries()) {
        const expected = visibleTranslations[i];
        const { rows, ...translation } = item.translation;
        assert.deepEqual(translation, { text: entries[i].text, origin: "machine" });
        assert.equal(translationCaptionVisible(tl.captions, item), expected !== undefined);
        assert.equal(flattenRows(rows), expected);
        if (!rows) continue;
        assert.ok(rows.length >= 1 && rows.length <= 2);
        assert.ok(cps(flattenRows(rows), item.start, item.end) <= 17);
        const [x0, y0, x1, y1] = hardCaptionBox(item, width, height, portrait, tl.captions.preset, undefined, visibleSource);
        const margin = (1 - slot.width) / 2;
        assert.ok(x0 >= margin - 1e-9 && x1 <= 1 - margin + 1e-9 && y0 >= 0 && y1 <= 1);
      }

      const { files, publish: metadata } = publish(tl);
      assert.deepEqual(parseSoft(files["captions.en.srt"], "srt"), expectedTranslation);
      assert.deepEqual(parseSoft(files["captions.en.vtt"], "vtt"), expectedTranslation);
      assert.deepEqual(metadata.captionTracks.translation.origins, ["machine"]);
      assert.deepEqual(metadata.ass.translation.provenance, { kind: "translation", origins: ["machine"] });
      const ass = assEvents(files["captions.en.ass"], 1);
      const sourceAss = assEvents(files["captions.ass"], 1);
      assert.equal(ass.length, entries.length);
      for (const [i, event] of ass.entries()) {
        assert.equal(event.start, sourceAss[i].start);
        assert.equal(event.end, sourceAss[i].end);
        assert.equal(event.body.replace(/^\{[^}]+\}/u, "").replaceAll(String.raw`\N`, " ").replace(/\s+/gu, " ").trim(),
          entries[i].text);
      }
    }
  }
});

test("S1 rejects stale source text and duplicate bilingual line bindings", (t) => {
  const f = fixture(t);
  const aspect = "9:16";
  const entries = timedTranslations(accepted(f.compile({ aspect })));
  const storyboard = translationsBoard(f, aspect, [
    entries[0], { ...entries[0], text: "Duplicate" }, { ...entries[1], source: "Stale source" },
  ]);
  const { errors, timeline } = f.compile({ aspect, storyboard, captions: { bilingual } });
  assert.deepEqual(errors, [
    'scene "narrated" captionTranslations.9:16 line 1: duplicate translation',
    'scene "narrated" captionTranslations.9:16 line 2: source does not match the aligned caption line',
  ]);
  assert.equal(timeline.captions.items[0].translation.text, entries[0].text);
  assert.equal(timeline.captions.items[1].translation, undefined);
});
