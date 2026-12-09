import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importCaptions, parseExternalCaptions } from "../cli/lib/captions/import.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { previewInputs } from "../cli/lib/core/preview-inputs.mjs";
import { loadProject, writeJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { buildPublishKit } from "../cli/lib/publish/kit.mjs";
import { compileTimeline, withAspect } from "../cli/lib/timeline/index.mjs";
import { captionAt, captionWindows } from "../shared/caption-timing.mjs";
import { hardCaptionBox } from "../shared/safe-layout.mjs";

const plain = [
  { start: 0.25, end: 1.125, text: "探测 & tracking\n第二行" },
  { start: 2, end: 3.5, text: "Apollo 11: <10 km" },
];
const lines = (cues) => cues.map(({ text, startMs, endMs }) => ({ text, start: startMs / 1000, end: endMs / 1000 }));
const srt = toSrt(plain);
const vtt = "\uFEFFWEBVTT Test\r\n\r\nNOTE comment\r\n\r\nintro\r\n00:00.250 --> 00:01.125\r\n探测 &amp; tracking\r\n第二行\r\n\r\n00:00:02.000 --> 00:00:03.500\r\nApollo 11: &lt;10 km\r\n";

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-caption-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("plain SRT and WebVTT round-trip millisecond intervals and multilingual line breaks", () => {
  for (const [format, input] of [["srt", `\uFEFF${srt.replaceAll("\n", "\r\n")}`], ["vtt", vtt]]) {
    const cues = parseExternalCaptions(input, format);
    assert.deepEqual(lines(cues), plain);
    const items = lines(cues).map((line, i) => ({ ...line, externalCue: cues[i].externalCue }));
    assert.equal(toSrt(items), srt);
    assert.deepEqual(lines(parseExternalCaptions(toVtt(items), "vtt")), plain);
  }
});

test("rejects overlap, bad timestamps, empty payloads and unsupported VTT timing metadata", () => {
  assert.throws(() => parseExternalCaptions(srt.replace("00:00:02,000", "00:00:01,124"), "srt"), /cue 2: overlaps cue 1/);
  assert.equal(parseExternalCaptions(srt.replace("00:00:02,000", "00:00:01,125"), "srt").length, 2);
  assert.throws(() => parseExternalCaptions(srt.replace("00:00:02,000", "00:00:00,100"), "srt"), /start-time order/);
  for (const bad of ["-00:00:02,000", "00:00:60,000", "00:00:02.000", "00:00:03,500"]) {
    assert.throws(() => parseExternalCaptions(srt.replace("00:00:02,000", bad), "srt"), /cue 2: invalid timestamp/);
  }
  assert.throws(() => parseExternalCaptions(srt.replace("Apollo 11: <10 km", " "), "srt"), /cue 2: missing text/);
  assert.throws(() => parseExternalCaptions(srt.replace("第二行\n\n2", "第二行\n2"), "srt"), /missing blank separator/);
  assert.throws(() => parseExternalCaptions(vtt.replace("00:01.125", "00:01.125 line:80%"), "vtt"), /timing settings/);
  assert.throws(() => parseExternalCaptions(vtt.replace("第二行", "<00:00.450>第二行"), "vtt"), /inline timestamps/);
  assert.throws(() => parseExternalCaptions(vtt.replace("WEBVTT Test", "WEBVTT\r\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0"), "vtt"), /header metadata/);
});

test("edit and scene clocks bind atomically without clipping at cut boundaries", (t) => {
  const root = scratch(t);
  const scenes = [{ id: "intro", from: 0, durationInFrames: 60 }, { id: "body", from: 60, durationInFrames: 60 }];
  const open = (config) => importCaptions({ file: "cut.srt", ...config }, scenes, { root, fps: 30 });
  writeFileSync(join(root, "cut.srt"), srt);
  assert.deepEqual(open().items.map(({ scene }) => scene), ["intro", "body"]);
  assert.throws(() => open({ offsetMs: -251 }), /cue 1: outside the edit/);
  assert.throws(() => open({ offsetMs: 501 }), /cue 2: outside the edit/);
  assert.throws(() => open({ offsetMs: -1 }), /cue 2: crosses a scene boundary/);
  assert.throws(() => open({ scene: "missing" }), /unknown scene/);
  assert.throws(() => open({ scene: "body" }), /cue 2: outside scene "body"/);
  writeFileSync(join(root, "cut.srt"), toSrt(plain.slice(0, 1)));
  const scoped = open({ scene: "body", offsetMs: -250 });
  assert.deepEqual(scoped.items, [{ externalCue: 1, text: plain[0].text, scene: "body", start: 2, end: 2.875 }]);
  assert.deepEqual({ clock: scoped.source.clock, scene: scoped.source.scene, offsetMs: scoped.source.offsetMs }, { clock: "scene", scene: "body", offsetMs: -250 });
  assert.throws(() => open({ scene: "body", offsetMs: -251 }), /outside scene "body"/);
  assert.throws(() => open({ file: "../cut.srt" }), /inside the project/);
  assert.throws(() => open({ file: "absent.vtt" }), /missing/);
  const outside = scratch(t);
  writeFileSync(join(outside, "outside.srt"), srt);
  symlinkSync(join(outside, "outside.srt"), join(root, "linked.srt"));
  assert.throws(() => open({ file: "linked.srt" }), /outside the project/);
  writeFileSync(join(root, "cut.srt"), Buffer.from([0xff]));
  assert.throws(() => open(), /valid UTF-8/);
});

test("published captions cannot be imported in place", (t) => {
  const root = scratch(t);
  mkdirSync(join(root, "out/publish"), { recursive: true });
  writeFileSync(join(root, "out/publish/captions.srt"), srt);
  symlinkSync(join(root, "out/publish/captions.srt"), join(root, "linked.srt"));
  linkSync(join(root, "out/publish/captions.srt"), join(root, "hard-linked.srt"));
  const scenes = [{ id: "cut", from: 0, durationInFrames: 120 }];
  for (const file of ["out/publish/captions.srt", "linked.srt", "hard-linked.srt"]) {
    assert.throws(() => importCaptions({ file }, scenes, { root, fps: 30 }), /out\/publish/);
  }
});

test("project settings replace presentation only, bind both aspects, and export from each cut", (t) => {
  const root = scratch(t);
  writeFileSync(join(root, "cut.vtt"), vtt);
  const settings = { name: "caption-test", title: "Caption test", pipeline: "documentary", style: "midnight-data", aspect: "16:9", captions: { style: "word-cards", preset: "clean-lower", external: { file: "cut.vtt" } } };
  assert.deepEqual(validateNamed("project", settings), []);
  assert.notDeepEqual(validateNamed("project", { ...settings, captions: { external: { offsetMs: 0.5 } } }), []);
  writeJson(join(root, "onevideo.json"), settings);
  const project = loadProject(root);
  const script = { scenes: [{ id: "intro", narration: "native narration" }, { id: "body" }] };
  const storyboard = { scenes: [
    { id: "intro", type: "title", hold: 0.5, props: { title: "Intro" }, captionY: { "16:9": 0.75, "9:16": 0.65 } },
    { id: "body", type: "title", duration: 2, props: { title: "Body" }, captionPreset: "archive-strip" },
  ] };
  const timings = { scenes: { intro: { duration: 1.5, file: "audio/intro.wav", lines: [
    { start: 0.1, end: 1.4, text: "native narration", words: [{ text: "native narration", start: 0.1, end: 1.4 }] },
  ] } } };
  const args = { root, script, storyboard, timings };
  for (const [aspect, w, h, y] of [["16:9", 1920, 1080, 0.75], ["9:16", 1080, 1920, 0.65]]) {
    const { config, main } = withAspect(project, aspect);
    const { timeline, errors } = compileTimeline({ ...args, config, authoredConfig: main?.config });
    assert.deepEqual(errors, []);
    assert.deepEqual([timeline.width, timeline.height], [w, h]);
    const { external, ...native } = config.captions;
    const baseline = compileTimeline({ ...args, config: { ...config, captions: native }, authoredConfig: main?.config }).timeline;
    const { captions, ...unchanged } = timeline;
    const { captions: nativeCaptions, ...nativeTimeline } = baseline;
    assert.deepEqual(unchanged, nativeTimeline);
    assert.equal(nativeCaptions.source, undefined);
    assert.ok(nativeCaptions.items[0].words.length);
    assert.equal(toSrt(nativeCaptions.items), "1\n00:00:00,100 --> 00:00:01,400\nnative narration\n");
    assert.equal(toVtt(nativeCaptions.items), "WEBVTT\n\n00:00:00.100 --> 00:00:01.400\nnative narration\n");
    assert.deepEqual(captions.source, { kind: "external", format: "vtt", file: "cut.vtt", sha256: createHash("sha256").update(vtt).digest("hex"), clock: "edit", offsetMs: 0 });
    assert.deepEqual(captions.items.map(({ scene, text, start, end, style, externalCue }) => ({ scene, text, start, end, style, externalCue })), plain.map((line, i) => ({ ...line, scene: i ? "body" : "intro", style: "line", externalCue: i + 1 })));
    assert.ok(captions.items.every((item) => !("words" in item) && !("pages" in item) && !("cardSilences" in item)));
    assert.equal(captions.items[0].y, y);
    assert.equal(captions.items[1].preset, "archive-strip");
    const windows = captionWindows(captions.items);
    assert.equal(captionAt(windows, 0.249), undefined);
    assert.equal(captionAt(windows, 0.25).opacity, 1);
    assert.equal(captionAt(windows, 1.125), undefined);
    assert.equal(captionAt(windows, 2).item.scene, "body");
    const { files } = buildPublishKit({ timeline, config, script });
    assert.equal(files["captions.srt"], srt);
    assert.deepEqual(lines(parseExternalCaptions(files["captions.vtt"], "vtt")), plain);
  }
  writeFileSync(join(root, "cut.vtt"), vtt.replace("00:00:02.000", "00:00:01.000"));
  const invalid = compileTimeline({ ...args, config: project.config });
  assert.match(invalid.errors[0], /captions\.external \(cut\.vtt\): cue 2: overlaps/);
  assert.deepEqual(invalid.timeline.captions.items, []);
});

test("a preview cannot attest to subtitle bytes changed since compilation", (t) => {
  const root = scratch(t);
  const file = join(root, "cut.srt");
  writeFileSync(file, toSrt(plain.slice(0, 1)));
  const captions = importCaptions({ file: "cut.srt" }, [{ id: "a", from: 0, durationInFrames: 60 }], { root, fps: 30 });
  const timeline = { captions };
  writeJson(join(root, "plan/timeline.json"), timeline);
  assert.equal(previewInputs(root, timeline)["cut.srt"], captions.source.sha256);
  writeFileSync(file, srt);
  assert.throws(() => previewInputs(root, timeline), /changed after the timeline was compiled/);
});

test("bilingual translation binds imported cue text and times by scene-local line and aspect", (t) => {
  const root = scratch(t);
  writeFileSync(join(root, "cut.vtt"), vtt);
  const captions = {
    wrap: "smart", external: { file: "cut.vtt" },
    bilingual: { sourceLanguage: "zh-CN", translationLanguage: "en", exportTranslation: true },
  };
  const entry = (source, text) => [{ line: 1, source, text, origin: "machine" }];
  const script = { scenes: [{ id: "intro" }, { id: "body" }, { id: "outro" }] };
  const storyboard = { scenes: [
    { id: "intro", type: "title", duration: 2, props: { title: "Intro" }, captionTranslations: {
      "16:9": entry(plain[0].text, "Wide intro"), "9:16": entry(plain[0].text, "Tall intro"),
    } },
    { id: "body", type: "title", duration: 2, props: { title: "Body" }, captionTranslations: {
      "9:16": entry(plain[1].text, "Tall scene two"),
    } },
    { id: "outro", type: "title", duration: 2, props: { title: "Outro" } },
  ] };
  const compile = (aspect) => compileTimeline({ root, config: { aspect, captions }, script, storyboard });
  for (const [aspect, expected] of [["16:9", ["Wide intro", undefined]], ["9:16", ["Tall intro", "Tall scene two"]]]) {
    const { timeline, errors } = compile(aspect);
    assert.deepEqual(errors, []);
    const { items } = timeline.captions;
    assert.deepEqual(items.map((item) => [item.scene, item.externalCue]), [["intro", 1], ["body", 2]]);
    assert.deepEqual(items.map((item) => item.translation?.text), expected);
    assert.deepEqual(items.map((item) => item.translation?.rows), expected.map((text) => text ? [text] : undefined));
    const windows = captionWindows(items);
    assert.equal(captionAt(windows, plain[0].start).item.translation.text, expected[0]);
    assert.equal(captionAt(windows, plain[0].end), undefined);
    const { files } = buildPublishKit({ timeline, script, config: {} });
    assert.equal(files["captions.srt"], srt);
    const translated = plain.flatMap(({ start, end }, i) => expected[i] ? [{ start, end, text: expected[i] }] : []);
    assert.deepEqual(lines(parseExternalCaptions(files["captions.en.vtt"], "vtt")), translated);
    assert.equal(files["captions.en.srt"], toSrt(translated));
    const portrait = aspect === "9:16";
    const box = (item) => hardCaptionBox(item, timeline.width, timeline.height, portrait, undefined, "smart");
    assert.ok(box(items[0])[1] < box({ ...items[0], text: plain[0].text.replace("\n", " ") })[1]);
  }
  storyboard.scenes[0].captionTranslations["16:9"] = entry("native narration", "Stale");
  storyboard.scenes[2].captionTranslations = { "16:9": entry(plain[1].text, "Wrong scene") };
  assert.deepEqual(compile("16:9").errors, [
    'scene "intro" captionTranslations.16:9 line 1: source does not match the aligned caption line',
    'scene "outro" captionTranslations.16:9 line 1: source does not match the aligned caption line',
  ]);
  assert.deepEqual(compile("9:16").errors, []);
});

test("millisecond-rounded cut edges switch on the owning scene's first frame", () => {
  const edge = 25 / 24;
  const msEdge = Math.round(edge * 1000) / 1000;
  const items = [{ scene: "a", start: 0.25, end: msEdge, externalCue: 1 }, { scene: "b", start: msEdge, end: 2, externalCue: 2 }];
  const windows = captionWindows(items, new Map([["a", { start: 0, end: edge }], ["b", { start: edge, end: 2 }]]));
  assert.equal(captionAt(windows, 24 / 24).item.scene, "a");
  assert.equal(captionAt(windows, edge).item.scene, "b");
  assert.equal(items[0].end, 1.042);
});
