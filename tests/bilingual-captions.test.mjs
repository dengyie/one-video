import { test } from "node:test";
import assert from "node:assert/strict";
import { compileCaptions } from "../cli/lib/captions/compile.mjs";
import { obsoleteOptionalCaptionFiles, optionalCaptionTrack, toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { buildPublishKit } from "../cli/lib/publish/kit.mjs";
import { schemaGate } from "../cli/lib/review/gates-plan.mjs";
import { captionAt, captionWindows, hardCaptionVisible, sourceCaptionVisible, translationCaptionVisible } from "../shared/caption-timing.mjs";
import { deviceCaptionSlot, hardCaptionBox, presetCaptionBox } from "../shared/safe-layout.mjs";

const wide = { width: 1920, height: 1080, aspect: "16:9" };
const tall = { width: 1080, height: 1920, aspect: "9:16" };
const bilingual = { sourceLanguage: "zh-cn", translationLanguage: "en", exportTranslation: true };
const entry = (line, source, text, extra) => ({ line, source, text, origin: "machine", ...extra });
const lines = [
  { text: "月球之旅", start: 0, end: 2 },
  { text: "月球之旅", start: 2, end: 3 },
  { text: "准备返航", start: 3, end: 3.5 },
  { text: "任务完成", start: 3.5, end: 4 },
];
const captionTranslations = {
  "16:9": [
    entry(2, "月球之旅", "A very long unrevised translation for a one second cue", { shortText: "Moon trip" }),
    entry(3, "准备返航", "Preparing to return home"),
  ],
  "9:16": [entry(1, "月球之旅", "Moon journey", { origin: "human-authored" })],
};

function compile(frame, config, { authored = { captionTranslations }, errors = [], scene = {}, captionY } = {}) {
  return compileCaptions([{ id: "moon", from: 30, captions: true, lines, ...scene }], config, {
    ...frame, fps: 30, place: () => {}, errors, captionY, captionScenes: new Map([["moon", authored]]),
  });
}

test("bilingual tracks bind exact source lines within the selected aspect and preserve primary cue bytes", () => {
  const baseline = compile(wide, {}, { authored: {} });
  const captions = compile(wide, { bilingual });
  assert.deepEqual(captions.items.map(({ translation, ...item }) => item), baseline.items);
  assert.deepEqual(captions.items.map((item) => item.translation?.rows), [undefined, ["Moon trip"], undefined, undefined]);
  assert.equal(captions.items[2].translation.text, "Preparing to return home");
  assert.equal(toSrt(captions.items), toSrt(baseline.items));
  assert.equal(toVtt(captions.items), toVtt(baseline.items));
  const portrait = compile(tall, { bilingual });
  assert.deepEqual(portrait.items.map((item) => item.translation?.rows), [["Moon journey"], undefined, undefined, undefined]);
  const windows = captionWindows(captions.items);
  assert.equal(captionAt(windows, 3).item.translation.rows[0], "Moon trip");
  assert.equal(captionAt(windows, 4).item.translation.rows, undefined);
});

test("bilingual tracks reject duplicate bindings, stale source text and identical language tags", () => {
  const errors = [];
  compile(wide, { bilingual }, { errors, authored: { captionTranslations: {
    "16:9": [entry(1, "月球之旅", "Moon"), entry(1, "月球之旅", "Dupe"), entry(3, "typo", "Stale"), entry(5, "missing", "Missing")],
  } } });
  assert.match(errors.join("\n"), /line 1: duplicate translation/);
  assert.match(errors.join("\n"), /line 3: source does not match/);
  assert.match(errors.join("\n"), /line 5: source does not match/);
  const invalid = [];
  compile(wide, { bilingual: { ...bilingual, translationLanguage: "ZH-CN" } }, { errors: invalid, authored: {} });
  assert.match(invalid[0], /distinct language tags/);
  const unconfigured = [];
  compile(wide, {}, { errors: unconfigured });
  assert.match(unconfigured[0], /requires captions.bilingual/);
});

test("bilingual authoring schemas accept aspect bindings and reject newline cues and fake review labels", () => {
  const board = (translation) => ({
    scenes: [{ id: "moon", type: "title", props: { title: "Moon" }, captionTranslations: { "16:9": [translation] } }],
  });
  assert.deepEqual(schemaGate("project", {
    name: "moon", title: "Moon", pipeline: "graphics", style: "vector-flow", aspect: "16:9", captions: { bilingual },
  }), []);
  assert.deepEqual(schemaGate("storyboard", board(entry(1, "月球之旅", "Moon trip"))), []);
  assert.ok(schemaGate("storyboard", board(entry(1, "月球之旅", "Moon trip\n"))).length);
  assert.ok(schemaGate("storyboard", board(entry(1, "月球之旅", "Moon trip", { origin: "machine", reviewed: true }))).length);
});

test("bilingual hard-sub toggles are independent from optional SRT/VTT export", () => {
  const sourceOnly = compile(wide, { bilingual: { ...bilingual, translationBurnIn: false } });
  const translationOnly = compile(wide, { bilingual: { ...bilingual, sourceBurnIn: false } });
  const dual = compile(wide, { bilingual });
  assert.equal(sourceCaptionVisible(sourceOnly), true);
  assert.equal(translationCaptionVisible(sourceOnly, sourceOnly.items[1]), false);
  assert.equal(sourceCaptionVisible(translationOnly), false);
  assert.equal(hardCaptionVisible(translationOnly, translationOnly.items[0]), false);
  assert.equal(hardCaptionVisible(translationOnly, translationOnly.items[1]), true);
  assert.equal(translationCaptionVisible(dual, dual.items[1]), true);
  const off = compile(wide, { enabled: false, bilingual });
  assert.ok(off.items.every((item) => !hardCaptionVisible(off, item)));
  const kit = (captions) => buildPublishKit({ timeline: { captions }, config: {}, script: {} });
  assert.deepEqual(kit(sourceOnly), kit(translationOnly));
  assert.deepEqual(kit(off), kit(dual));
  assert.deepEqual(kit(dual).publish.captionTracks, {
    sourceLanguage: "zh-CN", translationLanguage: "en",
    translation: { srt: "captions.en.srt", vtt: "captions.en.vtt", origins: ["machine"] },
  });
  assert.match(kit(dual).files["captions.en.srt"], /00:00:03,000 --> 00:00:04,000\nA very long unrevised translation/);
  assert.match(kit(dual).files["captions.en.vtt"], /00:00:04\.000 --> 00:00:04\.500\nPreparing to return home/);
  assert.equal(kit(dual).files["captions.en.srt"].split("-->").length - 1, 2);
  assert.deepEqual(optionalCaptionTrack(compile(tall, { bilingual }), "9x16").captionTracks.translation,
    { srt: "captions.9x16.en.srt", vtt: "captions.9x16.en.vtt", origins: ["human-authored"] });
  assert.equal(kit(compile(wide, { bilingual: { ...bilingual, exportTranslation: false } })).files["captions.en.vtt"], undefined);
});

test("republishing removes only stale optional caption sidecars named in the previous kit", () => {
  const main = optionalCaptionTrack(compile(wide, { bilingual }));
  const portrait = optionalCaptionTrack(compile(tall, { bilingual }), "9x16");
  const previous = { ...main, formats: [portrait, { captionTracks: { translation: { srt: "captions.srt", vtt: "../captions.en.vtt" } } }] };
  assert.deepEqual(obsoleteOptionalCaptionFiles(previous, main), ["captions.9x16.en.srt", "captions.9x16.en.vtt"]);
  assert.deepEqual(obsoleteOptionalCaptionFiles(previous, null), [
    "captions.en.srt", "captions.en.vtt", "captions.9x16.en.srt", "captions.9x16.en.vtt",
  ]);
});

test("optional translation SRT keeps literal text while WebVTT escapes markup", () => {
  const text = "A & B < C > D";
  const captions = compile(wide, { bilingual }, {
    authored: { captionTranslations: { "16:9": [entry(1, "月球之旅", text)] } },
  });
  const { files } = optionalCaptionTrack(captions);
  assert.match(files["captions.en.srt"], /\nA & B < C > D\n/);
  assert.match(files["captions.en.vtt"], /\nA &amp; B &lt; C &gt; D\n/);
});

test("bilingual layout grows the shared plate without entering device chrome or crossing a custom anchor limit", () => {
  for (const frame of [wide, tall]) {
    const portrait = frame === tall;
    const { width, height } = frame;
    const { items } = compile(frame, { bilingual, preset: "documentary-bar" }, { scene: { type: "device" } });
    const item = items.find((item) => item.translation?.rows);
    assert.ok(item);
    const box = hardCaptionBox(item, width, height, portrait, "documentary-bar");
    const source = presetCaptionBox(item, width, height, portrait, "documentary-bar");
    const slot = deviceCaptionSlot(height, 1, portrait);
    assert.ok(Math.abs(box[3] - source[3]) < 1e-9);
    assert.ok(box[1] < source[1]);
    assert.ok((box[3] - box[1]) * height <= height - slot.top - slot.bottom);
  }
  const nearEdge = compile(wide, { bilingual }, { captionY: new Map([["moon", 0.95]]) });
  assert.equal(nearEdge.items[1].translation.rows, undefined);
  const hidden = compile(wide, { bilingual }, { scene: { captions: false } });
  assert.equal(hidden.items[1].translation.rows, undefined);
});

test("bilingual word-card layout fits the visible pages rather than the unsplit source", () => {
  const text = "山那边有个小镇".repeat(6);
  const translation = "A town lies beyond the hills.";
  const options = {
    scene: { lines: [{ text, start: 0, end: 3 }] },
    authored: { captionTranslations: { "16:9": [entry(1, text, translation)] } },
    captionY: new Map([["moon", 0.85]]),
  };
  const [line] = compile(wide, { bilingual }, options).items;
  const [cards] = compile(wide, { bilingual, style: "word-cards" }, options).items;
  assert.equal(line.translation.rows, undefined);
  assert.ok(cards.pages.length > 1);
  assert.deepEqual(cards.translation.rows, [translation]);
});
