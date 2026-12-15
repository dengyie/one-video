import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { captionBand, placeCaptions } from "../cli/lib/captions/layout.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { writeJson } from "../cli/lib/core/project.mjs";
import { visualLength } from "../cli/lib/core/text.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { depthAt, subjectShare } from "../cli/lib/vision/subject.mjs";
import { meets } from "../shared/boxes.mjs";
import { translationCaptionVisible } from "../shared/caption-timing.mjs";
import { captionPlateMetrics, deviceCaptionSlot, hardCaptionBox, lowerThirdBox } from "../shared/safe-layout.mjs";
import { buildFixture } from "./fixtures/captions-s0/fixture.mjs";
import { wordStartReport } from "./fixtures/captions-s2.mjs";
import { ROOT } from "./helpers.mjs";

const aspects = ["16:9", "9:16"];
const preset = "documentary-bar";
const bilingual = { sourceLanguage: "zh-CN", translationLanguage: "en", exportTranslation: true };
const strip = { type: "lower-third", text: "NASA", subtitle: "Archive", x: 0.43, y: 0.84, t: 0.25, end: 2.8 };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-captions-s2-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return buildFixture(root);
}

function cut(f, aspect, { gradient = false, lowerThird = false } = {}) {
  const { inputs } = f;
  const storyboard = structuredClone(inputs.storyboard);
  const scene = storyboard.scenes[0];
  scene.captionTranslations = { [aspect]: [{
    line: 1, source: inputs.timings.scenes.narrated.lines[0].text, text: "NASA recorded the Apollo 11 landing.", origin: "machine",
  }] };
  if (lowerThird) scene.overlays = [strip];
  const { timeline, errors } = compileTimeline({ ...inputs, storyboard, config: {
    name: "captions-s2", aspect, fps: f.manifest.fps,
    captions: { style: "word-cards", preset, bilingual, ...(gradient && { gradient }) },
  } });
  assert.deepEqual(errors, []);
  return timeline;
}

test("S2 dual-aspect bilingual gradient preserves caption geometry, tracks and timing", (t) => {
  const f = fixture(t);
  for (const aspect of aspects) {
    const solid = cut(f, aspect), gradient = cut(f, aspect, { gradient: true });
    const { width, height, captions } = gradient;
    const portrait = aspect === "9:16";
    const slot = deviceCaptionSlot(height, 1, portrait);
    assert.equal(captions.preset, preset);
    assert.equal(captions.gradient, true);
    const { gradient: enabled, ...same } = captions;
    assert.deepEqual({ ...gradient, captions: same }, solid);
    const solidMetrics = captionPlateMetrics(1, portrait, preset);
    const { solidPlate, plate, ...gradientMetrics } = captionPlateMetrics(1, portrait, preset, enabled);
    const { plate: solidFill, ...geometry } = solidMetrics;
    assert.match(plate.background, /^linear-gradient/);
    assert.match(solidFill.background, /^rgba/);
    assert.deepEqual(gradientMetrics, geometry);
    assert.ok(solidPlate);
    const item = captions.items[0];
    assert.ok(translationCaptionVisible(captions, item));
    const box = hardCaptionBox(item, width, height, portrait, preset);
    assert.deepEqual(captionBand(undefined, 1, portrait, undefined, box), box);
    const margin = (1 - slot.width) / 2;
    assert.ok(box[0] >= margin && box[2] <= 1 - margin && box[1] >= 0 && box[3] <= 1);
    assert.equal(toSrt(captions.items), toSrt(solid.captions.items));
    assert.equal(toVtt(captions.items), toVtt(solid.captions.items));
  }
});

test("S2 long mixed-script word cards fit both budgets without changing canonical text", (t) => {
  const f = fixture(t);
  for (const [aspect, budget] of [["16:9", 16], ["9:16", 10]]) {
    const [item] = cut(f, aspect).captions.items;
    const pages = item.pages.map(({ text }) => text);
    assert.ok(visualLength(item.text) > 16);
    assert.ok(pages.length >= 4);
    assert.equal(pages.join(""), item.text);
    assert.equal(item.text, f.inputs.timings.scenes.narrated.lines[0].text);
    for (const page of pages) assert.ok(visualLength(page.trim()) <= budget + 1e-9, `${aspect}: ${page}`);
    for (const token of ["Apollo 11", "NASA", "1969年7月20日", "384,400 km", "8天", "4.5%"]) {
      assert.ok(pages.some((page) => page.includes(token)), `${aspect}: ${token}`);
    }
  }
});

function grayDepth(width, height, box) {
  const chunk = (id, bytes) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(bytes.length);
    head.write(id, 4, "ascii");
    return Buffer.concat([head, bytes, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height);
  const [x0, y0, x1, y1] = box;
  for (let y = Math.floor(y0 * height); y < Math.ceil(y1 * height); y++) {
    const start = y * (width + 1) + 1;
    rows.fill(255, start + Math.floor(x0 * width), start + Math.ceil(x1 * width));
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("S2 placement dodges a foreground subject, respects authors and protects device slots", (t) => {
  const f = fixture(t);
  const { root } = f.inputs;
  for (const aspect of aspects) {
    const tl = cut(f, aspect);
    const { width, height, fps, captions } = tl;
    const portrait = aspect === "9:16";
    const item = captions.items[0];
    const box = (c) => hardCaptionBox(c, width, height, portrait, preset);
    const bottom = box(item);
    const path = join(root, "public", "depth.png");
    writeFileSync(path, grayDepth(width / 12, height / 12, [0.29, bottom[1], 0.71, bottom[3]]));
    const usedAssets = { subject: { depth: "depth.png" } };
    const scene = { id: item.scene, type: "footage", start: 0, props: { asset: "subject" } };
    const depth = depthAt(root, scene, usedAssets, fps, 1);
    assert.ok(subjectShare(depth, captionBand(undefined, 1, portrait, undefined, bottom), width, height) > 0.25);
    const place = (sc, captionY) => {
      const placed = structuredClone(item);
      placeCaptions([sc], [placed], { root, usedAssets, fps, width, height, preset, bilingual: captions.bilingual,
        captionY: new Map([[sc.id, captionY]]) });
      return placed;
    };
    const moved = place(scene);
    assert.equal(moved.top, true);
    assert.ok(box(moved)[3] < bottom[1]);
    assert.equal(subjectShare(depth, box(moved), width, height), 0);
    const authored = place(scene, 0.42);
    assert.equal(authored.top, undefined);
    assert.equal(box(authored)[1], 0.42);
    const missing = place({ ...scene, props: {} });
    assert.deepEqual(missing, item);
    const device = place({ ...scene, type: "device", backdrop: { asset: "subject" } }, 0.42);
    assert.deepEqual(device, item);
    const slot = deviceCaptionSlot(height, 1, portrait);
    const [left, top, right, bottomOfSlot] = captionBand(undefined, 1, portrait, { ...slot, height });
    assert.ok(box(device)[0] >= left && box(device)[2] <= right);
    assert.ok(box(device)[3] - box(device)[1] <= bottomOfSlot - top);
  }
});

test("S2 the compiled landscape lower-third clears a bilingual caption plate", (t) => {
  const tl = cut(fixture(t), "16:9", { gradient: true, lowerThird: true });
  const { width, height, scenes, captions } = tl;
  const item = captions.items[0];
  const plate = captionBand(scenes[0].shots, 1, false, undefined, hardCaptionBox(item, width, height, false, preset));
  const moved = scenes[0].overlays.find((o) => o.type === "lower-third");
  assert.ok(meets(lowerThirdBox(strip, width, height), plate));
  assert.ok(moved.y < strip.y);
  assert.ok(!meets(lowerThirdBox(moved, width, height), plate));
});

test("S2 word-start metrics separate estimated errors from uncovered intervals", (t) => {
  const f = fixture(t);
  const tl = cut(f, "16:9");
  const [item] = tl.captions.items;
  let offset = 0;
  const reference = item.words.map((word, i) => {
    const entry = { ...word, offset, timingSource: i === 4 ? "estimated" : "measured-asr" };
    offset += word.text.length;
    return entry;
  });
  const estimated = reference.map((word, i) => ({
    ...word, startMs: word.startMs + ([20, 150, 160, -40][i] ?? 0), timingSource: "estimated",
  })).filter((_, i) => i !== 6);
  const report = wordStartReport([item.start * 1000, item.end * 1000], reference, estimated);
  assert.deepEqual(report, {
    compared: 5, maeMs: 74, maxAbsMs: 160, outliers: [{ text: reference[2].text, startMs: reference[2].startMs, errorMs: 160 }],
    uncovered: [
      { startMs: 0, endMs: 200, reason: "no-measured-anchor" },
      { startMs: 820, endMs: 1120, reason: "no-measured-anchor" },
      { startMs: 1820, endMs: 2080, reason: "unmeasured-reference" },
      { startMs: 2080, endMs: 2320, reason: "no-measured-anchor" },
      { startMs: 2650, endMs: 3000, reason: "no-estimated-match" },
    ],
  });
  assert.deepEqual(wordStartReport([0, 200], [], []), {
    compared: 0, maeMs: null, maxAbsMs: null, outliers: [],
    uncovered: [{ startMs: 0, endMs: 200, reason: "no-measured-anchor" }],
  });
});

test("S2 publish.json binds every subtitle hash to the reviewed MP4 and timeline", (t) => {
  const f = fixture(t);
  const { root } = f.inputs;
  const cli = join(ROOT, "cli", "onevideo.mjs");
  const run = (...args) => execFileSync(process.execPath, [cli, ...args],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  const json = (file, data) => writeJson(join(root, file), data);
  const sha = (file) => fileSha256(join(root, file));
  const version = "out/versions/v1.mp4", alias = "out/captions-s2.mp4", portrait = "out/captions-s2.9x16.mp4";
  mkdirSync(join(root, "out", "versions"), { recursive: true });
  writeFileSync(join(root, version), "versioned render fixture bytes");
  linkSync(join(root, version), join(root, alias));
  writeFileSync(join(root, portrait), "portrait render fixture bytes");
  json("onevideo.json", { name: "captions-s2", title: "S2", pipeline: "documentary", aspect: "16:9", publish: { exportAss: true } });
  json("plan/script.json", f.inputs.script);
  json("plan/timeline.json", cut(f, "16:9", { gradient: true }));
  json("plan/timeline.9x16.json", cut(f, "9:16", { gradient: true }));
  json("out/renders.json", { renders: [{ v: 1, file: version, alias, at: "2026-12-08T00:00:00.000Z" }] });
  const main = { video: alias, version, sha256: sha(version), timeline: sha("plan/timeline.json") };
  const port = { aspect: "9:16", video: portrait, sha256: sha(portrait), timeline: sha("plan/timeline.9x16.json"), mainTimeline: main.timeline };
  json("plan/review.json", { verdict: "pass", subject: main, evidence: { timelineMatches: true } });
  json("plan/review.9x16.json", { verdict: "pass", subject: port, evidence: { timelineMatches: true } });
  assert.throws(() => run("publish", "--no-web", "--no-archive"), /awaiting-approval/);
  run("approve", "review");
  run("approve", "review", "--aspect", "9:16");
  run("publish", "--no-web", "--no-archive");
  const pub = JSON.parse(readFileSync(join(root, "plan/publish.json"), "utf8"));
  assert.deepEqual([pub.video, pub.videoSha256, pub.timelineSha256], [version, main.sha256, main.timeline]);
  assert.equal(pub.formats.length, 1);
  const [variant] = pub.formats;
  assert.deepEqual([variant.file, variant.sha256, variant.timelineSha256], [portrait, port.sha256, port.timeline]);
  for (const [entry, base] of [[pub, "captions"], [variant, "captions.9x16"]]) {
    const tracks = (name) => Object.fromEntries(["srt", "vtt", "ass"].map((ext) => [ext, sha(`out/publish/${name}.${ext}`)]));
    assert.deepEqual(entry.captionsSha256, { ...tracks(base), translation: tracks(base + ".en") });
  }
  writeFileSync(join(root, version), "not the reviewed render");
  assert.throws(() => run("publish", "--no-web", "--no-archive"), /review stage is stale/);
});

test("S2 fixed browser frames, preview contrast and independent QC in both aspects", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "set ONEVIDEO_RENDER_REGRESSION=1",
  timeout: 300_000,
}, (t) => {
  const evidence = process.env.ONEVIDEO_CAPTIONS_S2_EVIDENCE;
  for (const aspect of aspects) {
    const tag = aspect.replace(":", "x");
    const root = evidence ? join(evidence, tag) : mkdtempSync(join(tmpdir(), "ov-captions-s2-render-"));
    if (evidence) mkdirSync(root, { recursive: true });
    else t.after(() => rmSync(root, { recursive: true, force: true }));
    const { inputs } = buildFixture(root);
    const cli = join(ROOT, "cli", "onevideo.mjs");
    const run = (...args) => {
      try {
        return execFileSync(process.execPath, [cli, ...args], {
          cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000,
        });
      } catch (error) {
        assert.fail(`${aspect} onevideo ${args.join(" ")}: ${error.message}\n${error.stdout}\n${error.stderr}`);
      }
    };
    const json = (file, data) => writeJson(join(root, file), data);
    const read = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
    const storyboard = structuredClone(inputs.storyboard);
    storyboard.scenes[0].captionTranslations = { [aspect]: [{
      line: 1, source: inputs.timings.scenes.narrated.lines[0].text, text: "NASA recorded the Apollo 11 landing.", origin: "machine",
    }] };
    storyboard.scenes[0].layers = { fx: { effects: [
      { id: "brief-glow", kind: "glow", at: 1.5, x: 0.9, y: 0.15, size: 0.1, color: "#ffda7a", duration: 0.15 },
    ] } };
    json("onevideo.json", {
      name: "captions-s2", title: "S2", pipeline: "documentary", style: "paper-documentary", aspect, fps: 30,
      captions: { style: "word-cards", preset, gradient: true, bilingual },
    });
    json("plan/script.json", { title: "S2", ...inputs.script });
    json("plan/storyboard.json", storyboard);
    json("plan/timings.json", inputs.timings);
    // The source is a synthetic timing fixture, not a release script.
    run("preview", "--at", "0.25,0.9", "--force");
    const contrast = read("out/qc/contrast.json");
    assert.equal(contrast.pass, true);
    assert.equal(contrast.evidence.aspect, aspect);
    const sample = contrast.evidence.samples.find(({ frame }) => frame === 30);
    assert.ok(sample?.file && existsSync(join(root, sample.file)));
    assert.match(contrast.scenes.find(({ scene }) => scene === "narrated").worst.caption.text, /NASA recorded/);
    assert.ok(contrast.evidence.coverage.some(({ kind, status }) => kind === "caption" && status === "sampled"));
    const fx = contrast.evidence.samples.find(({ reasons }) => reasons.includes("fx"));
    assert.ok(fx?.file && fx.frame > 45 && fx.frame < 50);
    const preview = read("plan/preview.json");
    assert.ok(preview.scenes.find(({ id }) => id === "narrated").stills.includes(fx.file));
    run("approve", "preview");
    run("render", "--concurrency", "1", "--force");
    const result = run("qc");
    const report = read("plan/review.json");
    assert.match(result, /verdict: (PASS|WARN)/);
    assert.equal(report.evidence.aspect, aspect);
    assert.equal(report.evidence.timelineMatches, true);
    assert.match(report.subject.version, /^out\/versions\/v\d+\.mp4$/);
    t.diagnostic(`${aspect}: contrast passed; QC ${report.verdict}; ${contrast.evidence.coverage.length} preview coverage records`);
  }
});
