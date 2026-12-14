import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { obsoleteOptionalCaptionFiles, optionalAssTracks } from "../cli/lib/captions/index.mjs";
import { importCaptions } from "../cli/lib/captions/import.mjs";
import { styleDef } from "../cli/lib/core/project.mjs";

const frame = (width, height, items, captions = {}) => ({
  width, height, captions: { items, ...captions },
  scenes: [{ id: "device", type: "device" }],
  theme: { fonts: { body: '"Noto Sans CJK SC", sans-serif' }, colors: { text: "#102030", highlight: "#123456" } },
});

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "ov-ass-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("ASS presets use play resolution, safe widths, theme font, and authored/aspect/device anchors", () => {
  const cues = [
    { text: "Caption", start: 0, end: 1 },
    { text: "Caption", start: 1, end: 2, preset: "clean-lower", top: true },
    { text: "Caption", start: 2, end: 3, preset: "archive-strip", y: 0.4, top: true },
    { text: "Caption", start: 3, end: 4, preset: "default", scene: "device", y: 0.4 },
  ];
  for (const [width, height, font, margin, anchors, clip] of [
    [1920, 1080, 42, 192, [979.65, 63.35, 468.35, 967], "\\clip(0,868,1920,1066)"],
    [1080, 1920, 54, 65, [1557.55, 245.45, 812.45, 1722], "\\clip(0,1538,1080,1906)"],
  ]) {
    const { files, ass } = optionalAssTracks(frame(width, height, cues, { preset: "documentary-bar" }), true);
    const content = files["captions.ass"];
    assert.deepEqual(ass.playRes, { width, height });
    assert.ok(content.includes("PlayResX: " + width + "\nPlayResY: " + height));
    assert.ok(content.includes("Style: Caption,Noto Sans CJK SC," + font + ","));
    assert.ok(content.includes(",8," + margin + "," + margin + ",0,"));
    for (const y of anchors) assert.ok(content.includes("\\pos(" + width / 2 + "," + y + ")"), content);
    assert.ok(content.includes(clip));
    const plates = content.split("\n").filter((line) => line.startsWith("Dialogue: 0,"));
    for (const [i, opacity] of ["17", "29", "0F", "24"].entries()) assert.ok(plates[i].includes("\\1a&H" + opacity + "&"));
    assert.match(plates[0], / b /);
    assert.match(plates[1], / b /);
    assert.doesNotMatch(plates[2], / b /);
    assert.ok(content.includes("\\1c&H302010&"));
  }
});

test("ASS uses the playful collage caption ink and emphasis on its default plate", () => {
  const cue = { text: "Red fox", start: 0, end: 1, emphasis: [{ start: 0, end: 3 }] };
  const tl = frame(1920, 1080, [cue]);
  tl.theme = styleDef("playful-collage");
  const { files } = optionalAssTracks(tl, true);
  assert.match(files["captions.ass"], /\\1c&HF7FDFF&\\fscx100\}\{\\b800\\1c&H98E6FF&\}Red\{\\b600\\1c&HF7FDFF&\} fox/);
});

test("ASS keeps full bilingual text and real imported cue provenance without using burn-in rows", (t) => {
  const root = scratch(t);
  writeFileSync(join(root, "captions.srt"), "1\n00:00:00,125 --> 00:00:01,005\n探测, Apollo\n第二行\n");
  const imported = importCaptions({ file: "captions.srt" }, [{ id: "scene", from: 0, durationInFrames: 60 }], { root, fps: 30 });
  const [line] = imported.items;
  line.translation = { text: "Full, original translation", rows: ["Short display"], origin: "machine" };
  const bilingual = { sourceLanguage: "zh-CN", translationLanguage: "en", exportTranslation: true, sourceBurnIn: false, translationBurnIn: false };
  const tl = frame(1080, 1920, imported.items, { enabled: false, source: imported.source, bilingual });
  const { files, ass } = optionalAssTracks(tl, true, "9x16");
  assert.deepEqual(Object.keys(files), ["captions.9x16.ass", "captions.9x16.en.ass"]);
  assert.deepEqual(ass.source.provenance, imported.source);
  assert.equal(ass.source.language, "zh-CN");
  assert.equal(ass.translation.language, "en");
  assert.deepEqual(ass.translation.provenance, { kind: "translation", origins: ["machine"] });
  assert.ok(files["captions.9x16.ass"].includes("探测, Apollo\\N第二行"));
  assert.ok(files["captions.9x16.en.ass"].includes("Full, original translation"));
  assert.ok(files["captions.9x16.en.ass"].includes("Style: Caption,Noto Sans CJK SC,40,"));
  assert.doesNotMatch(files["captions.9x16.en.ass"], /Short display/);
  for (const content of Object.values(files)) assert.match(content, /0:00:00\.13,0:00:01\.01/);
  bilingual.exportTranslation = false;
  assert.equal(optionalAssTracks(tl, true).ass.translation, undefined);
  assert.deepEqual(optionalAssTracks(tl, false), { files: {} });
});

test("ASS shifts a full translation upwards if it would fall below a low authored anchor", () => {
  const text = Array.from({ length: 7 }, (_, i) => "Translation line " + (i + 1)).join("\n");
  const bilingual = { sourceLanguage: "zh", translationLanguage: "en", exportTranslation: true };
  const cue = { text: "源文", y: 0.85, start: 0, end: 1, translation: { text, origin: "machine" } };
  const { files, ass } = optionalAssTracks(frame(1080, 1920, [cue], { bilingual }), true);
  assert.match(files["captions.en.ass"], /\\an7\\pos\([^,]+,1550\)/);
  assert.match(files["captions.en.ass"], /\\an5\\pos\(540,1735\)/);
  assert.ok(files["captions.en.ass"].includes(text.replaceAll("\n", "\\N")));
  assert.ok(ass.translation.degradations.includes("a caption was shifted to fit within the frame"));
  assert.ok(!ass.source.degradations.includes("a caption was shifted to fit within the frame"));
});

test("ASS semantic wrapping leaves Cyrillic and Arabic translation words intact", () => {
  for (const [language, text] of [
    ["ru", "Это достаточно длинное предложение и несколько последовательных слов для проверки переноса кириллицы на следующую строку."],
    ["ar", "هذه ترجمة طويلة باللغة العربية يجب أن تظهر بشكل مناسب مع الحفاظ على الكلمات الكاملة قبل الانتقال إلى السطر الجديد."],
  ]) {
    const bilingual = { sourceLanguage: "zh", translationLanguage: language, exportTranslation: true };
    const cue = { text: "源文", start: 0, end: 1, translation: { text, origin: "human-authored" } };
    const { files } = optionalAssTracks(frame(1080, 1920, [cue], { bilingual }), true);
    const dialogue = files["captions." + language + ".ass"].split("\n").find((line) => line.startsWith("Dialogue: 1,"));
    const rows = dialogue.slice(dialogue.indexOf("}") + 1).split("\\N");
    assert.ok(rows.length > 1);
    assert.equal(rows.join(" "), text);
  }
});

test("ASS requests libass BiDi autodetection while preserving logical RTL text and punctuation", () => {
  const text = "مرحبًا Apollo 11!";
  const bilingual = { sourceLanguage: "en", translationLanguage: "ar", exportTranslation: true };
  const cue = { text: "Hello Apollo 11!", start: 0, end: 1, translation: { text, origin: "human-authored" } };
  const { files } = optionalAssTracks(frame(1080, 1920, [cue], { bilingual }), true);
  for (const file of Object.values(files)) assert.match(file, /^Style: Caption,.*,-1$/m);
  assert.ok(files["captions.ar.ass"].trimEnd().endsWith(text));
});

test("ASS wraps and emphasizes canonical text safely, reports degradation, and rounds short cues", () => {
  const text = "追踪 Apollo 11，与控制中心交谈，返回轨道继续前进\n{\\pos(1,2)} \\N \\n \\h";
  const cues = [
    { text, start: 59.998, end: 60.001, emphasis: [{ start: 3, end: 12 }], style: "word-cards", pages: [{ text: "NOT THE SOURCE" }] },
    { text: "karaoke", start: 60.014, end: 60.1, style: "karaoke" },
    { text: "kinetic", start: 60.1, end: 60.55, style: "kinetic" },
    { text: "ALSO NOT THE SOURCE", start: 1, end: 1 },
  ];
  const { files, ass } = optionalAssTracks(frame(1080, 1920, cues), true);
  const output = files["captions.ass"];
  assert.match(output, /0:01:00\.00,0:01:00\.01/);
  assert.match(output, /0:01:00\.01,0:01:00\.10/);
  assert.match(output, /0:01:00\.10,0:01:00\.55/);
  assert.match(output, /\{\\b800\\1c&H563412&\}Apollo 11\{\\b600\\1c&H302010&\}/);
  assert.ok(output.includes("\\N\\{\\\u2060pos(1,2)\\} \\\u2060N \\\u2060n \\\u2060h"));
  assert.equal(output.match(/\\N/g).length, 2);
  assert.doesNotMatch(output, /NOT THE SOURCE/);
  assert.equal(ass.source.cues, 3);
  assert.deepEqual(ass.source.degradations, [
    "burn-in display windows, fades and CSS text shadows are not exported",
    "word-cards: exported as a static full line without animation, reading highlights or word cards",
    "karaoke: exported as a static full line without animation, reading highlights or word cards",
    "kinetic: exported as a static full line without animation, reading highlights or word cards",
    "cues with invalid or nonpositive intervals were skipped",
  ]);
});

test("ASS cleanup only removes stale sidecars previously declared in publish metadata", () => {
  const manifest = {
    ass: { source: { file: "captions.ass" }, translation: { file: "captions.en.ass" } },
    formats: [
      { ass: { source: { file: "captions.9x16.ass" }, translation: { file: "captions.9x16.en.ass" } } },
      { ass: { source: { file: "../captions.ass" }, translation: { file: "captions.vtt" } } },
    ],
  };
  assert.deepEqual(obsoleteOptionalCaptionFiles(manifest, { ass: { source: { file: "captions.ass" } } }),
    ["captions.en.ass", "captions.9x16.ass", "captions.9x16.en.ass"]);
});

const ffmpegFilters = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout ?? "";
test("FFmpeg demuxes and round-trips ASS events, and libass paints only during the cue", {
  skip: !/\bass\s+V->V/.test(ffmpegFilters) && "requires FFmpeg with libass",
}, (t) => {
  const cwd = scratch(t);
  const content = optionalAssTracks(frame(1080, 1920, [{
    text: "混排, Apollo\n{\\pos(1,2)} \\N", start: 0.125, end: 0.999,
  }], { preset: "documentary-bar" }), true).files["captions.ass"];
  const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", ...args], { cwd, maxBuffer: 8 * 1024 * 1024 });
  writeFileSync(join(cwd, "export.ass"), content);
  ffmpeg("-i", "export.ass", "-c:s", "copy", "round-trip.mkv");
  const restored = ffmpeg("-i", "round-trip.mkv", "-c:s", "copy", "-f", "ass", "-").toString();
  const dialogs = (script) => script.trim().split(/\r?\n/).filter((line) => line.startsWith("Dialogue: "));
  assert.deepEqual(dialogs(restored), dialogs(content));
  const raster = (filter) => ffmpeg("-f", "lavfi", "-i", "color=c=gray:s=1080x1920:r=4:d=0.5",
    "-vf", filter, "-pix_fmt", "gray", "-f", "rawvideo", "-threads", "1", "-");
  const plain = raster("null"), styled = raster("ass=export.ass");
  const size = 1080 * 1920;
  assert.deepEqual(styled.subarray(0, size), plain.subarray(0, size));
  assert.notDeepEqual(styled.subarray(size), plain.subarray(size));
  assert.deepEqual(styled.subarray(size, size + 1300 * 1080), plain.subarray(size, size + 1300 * 1080));
});

test("ASS exports an opt-in gradient plate as its solid lightest stop and keeps omitted options unchanged", () => {
  const cues = [{ text: "Caption", start: 0, end: 1 }];
  const solid = optionalAssTracks(frame(1920, 1080, cues, { preset: "documentary-bar" }), true);
  const graded = optionalAssTracks(frame(1920, 1080, cues, { preset: "documentary-bar", gradient: true }), true);
  const plain = optionalAssTracks(frame(1920, 1080, cues), true);
  const ungraded = optionalAssTracks(frame(1920, 1080, cues, { gradient: true }), true);
  assert.equal(ungraded.files["captions.ass"], plain.files["captions.ass"]);
  assert.notEqual(graded.files["captions.ass"], solid.files["captions.ass"]);
  assert.ok(graded.ass.source.degradations.includes("caption gradient plates are exported as a solid plate"));
  assert.ok(!solid.ass.source.degradations.includes("caption gradient plates are exported as a solid plate"));
  assert.match(graded.files["captions.ass"], /\\1c&H0E243A&\\1a&H17&/);
});
