import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { ffmpeg, ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { readQcBounds, writeQcBounds } from "../cli/lib/core/qc-bounds.mjs";
import { decodeGrayPng, runs, analyzeFrames, QC_DEFAULTS, repeatedSfx, runQc, sampleGrayFrames, verifyBlackRuns, voiceGaps } from "../cli/lib/vision/qc.mjs";
import { frameLocation } from "../cli/lib/review/evidence.mjs";
import { recordRender, timelineHash } from "../cli/lib/publish/renders.mjs";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { readWav, writeWav } from "../cli/lib/audio/wav.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { mixFfmpeg } from "../cli/lib/audio/mix-compare.mjs";

test("QC does not apply the loudness target to a linked, intentionally silent credits cut", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-silent-credits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { timeline } = compileTimeline({
    config: { fps: 8, width: 64, height: 36, soundDirection: true, music: { enabled: false } },
    script: { scenes: [{ id: "credits", beat: "credits" }] },
    storyboard: { scenes: [{ id: "credits", type: "sources", duration: 2, props: { auto: false } }] },
  });
  const video = join(dir, "cut.mp4"), outDir = join(dir, "qc");
  await mixFfmpeg(["-f", "lavfi", "-i", "testsrc2=size=64x36:rate=8", "-f", "lavfi", "-i", "anullsrc=r=48000",
    "-t", "2", "-c:v", "libx264", "-c:a", "aac", video]);
  const check = async (trustTransitions) => (await runQc({ video, timeline, outDir, trustTransitions })).checks.find(({ id }) => id === "loudness");
  assert.equal((await check(true)).status, "not_checked");
  assert.equal((await check(false)).status, "fail");
});

test("QC recognizes a linked silent ending after narration, but not overlapping narration", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-silent-ending-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { timeline } = compileTimeline({
    config: { fps: 8, width: 64, height: 36, soundDirection: true, music: { enabled: false } },
    script: { scenes: [{ id: "ending", beat: "landing", narration: "The end." }] },
    storyboard: { scenes: [{ id: "ending", type: "title", duration: 5, props: { title: "The end" }, cues: { resolve: 0.5 } }] },
    timings: { scenes: { ending: { file: "narrator.wav", duration: 1, lines: [{ start: 0, end: 1, text: "The end." }] } } },
  });
  assert.equal(timeline.scenes[0].audio, "narrator.wav");
  const video = join(dir, "ending.mp4"), outDir = join(dir, "qc");
  await mixFfmpeg(["-f", "lavfi", "-i", "testsrc2=size=64x36:rate=8", "-f", "lavfi", "-i", "anullsrc=r=48000",
    "-t", "3", "-c:v", "libx264", "-c:a", "aac", video]);
  const check = async (offset) => (await runQc({ video, timeline, outDir, offset, partFrameCount: 24 })).checks
    .find(({ id }) => id === "loudness").status;
  assert.equal(await check(0.5), "fail");
  assert.equal(await check(1), "not_checked");
});

test("voice QC catches silent lines at the edges and confines findings to the rendered part", () => {
  const dir = mkdtempSync(join(tmpdir(), "ov-voice-qc-"));
  try {
    const audio = "narrator.wav", sampleRate = 8000;
    const samples = Int16Array.from({ length: 4 * sampleRate }, (_, i) => i >= sampleRate && i < 2 * sampleRate ? 6500 * Math.sin(i / 10) : 0);
    writeWav(join(dir, audio), { channels: 1, sampleRate, samples });
    const timeline = { duration: 7, scenes: [{ start: 3, duration: 4, audio, lines: [
      { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 3, end: 4 },
    ] }] };
    const readVoice = (file) => readWav(join(dir, file));
    assert.deepEqual(voiceGaps(timeline, { readVoice }), [[3, 4], [6, 7]]);
    assert.deepEqual(voiceGaps(timeline, { readVoice, offset: 4, span: 2.5 }), [[2, 2.5]]);
    assert.deepEqual(voiceGaps(timeline, { readVoice: (file) => readWav(join(dir, "missing", file)) }), [[3, 4], [4, 5], [6, 7]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function crcTable() {
  return Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
}
const T = crcTable();
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = T[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
// Gray PNG whose rows use filter types 0..4 in turn, to exercise every unfilter path.
function grayPng(w, h, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = [];
  for (let y = 0; y < h; y++) {
    const ft = y % 5;
    raw.push(ft);
    for (let x = 0; x < w; x++) {
      const a = x ? px[y * w + x - 1] : 0, b = y ? px[(y - 1) * w + x] : 0, c = x && y ? px[(y - 1) * w + x - 1] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][ft];
      raw.push((px[y * w + x] - pred) & 255);
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(raw))), chunk("IEND", Buffer.alloc(0))]);
}

test("decodeGrayPng handles all five filter types", () => {
  const w = 7, h = 10;
  const px = Uint8Array.from({ length: w * h }, (_, i) => (i * 37 + (i % 5) * 11) & 255);
  const d = decodeGrayPng(grayPng(w, h, px));
  assert.equal(d.width, w);
  assert.equal(d.height, h);
  assert.deepEqual(Array.from(d.pixels), Array.from(px));
});

test("runs groups consecutive flags into second ranges", () => {
  assert.deepEqual(runs([false, true, true, false, true], 0.5), [[0.5, 1.5], [2, 2.5]]);
});

const frame = (v, n = 64) => Uint8Array.from({ length: n }, () => v);

test("black recheck refines actual frame bounds and rejects a coarse-grid alias", async () => {
  const settings = { fps: 24, step: 12, frameCount: 144, luma: 10, maxRun: 0.6, boxesAt: () => [] };
  const read = (picture) => async (_, __, pick) => Array.from({ length: 144 }, (_, f) => f).filter(pick).map((f) => frame(picture(f)));
  const actual = await verifyBlackRuns({ ...settings, candidates: [[2, 4]], read: read((f) => f >= 48 && f < 96 ? 0 : 120) });
  assert.deepEqual(actual, [{ from: 48, to: 96, confirmed: true }]);
  const alias = await verifyBlackRuns({ ...settings, candidates: [[2, 3]], read: read((f) => f === 48 || f === 60 ? 0 : 120) });
  assert.equal(alias[0].confirmed, false);
  const measured = read((f) => f >= 48 && f < 66 ? 0 : 120);
  const dip = await verifyBlackRuns({ ...settings, candidates: [[2, 3]], read: measured,
    transitions: [{ start: 45, end: 69, kind: "dip" }] });
  assert.equal(dip[0].expected, "dip");
  const outside = await verifyBlackRuns({ ...settings, candidates: [[2, 3]], read: measured,
    transitions: [{ start: 57, end: 69, kind: "dip" }] });
  assert.equal(outside[0].expected, undefined);
  assert.deepEqual(frameLocation({ scenes: [{ id: "a", from: 0, durationInFrames: 64 }, { id: "b", from: 64, durationInFrames: 80 }] },
    60, 108, 12), { scenes: ["a", "b"], fromFrame: 60, toFrameExclusive: 108, fileFrame: 48 });
});

test("dense black recheck separates missing overlay evidence from actual picture recovery", async (t) => {
  const fps = 30, step = 15, frameCount = 120, luma = 10, maxRun = 0.6;
  const sparse = (f) => f % step === 0 ? [] : undefined;
  const caption = [14 / 64, 26 / 36, 50 / 64, 31 / 36];
  const art = [0.8, 0, 0.95, 0.1];
  const dip = (start, end) => [{ start, end, kind: "dip" }];
  const unresolved = (from, to) => ({ from, to, confirmed: null });
  const clear = [{ from: 30, to: 60, confirmed: false }];
  const captionTimeline = { fps, width: 1920, height: 1080,
    scenes: [{ id: "a", type: "title", from: 0, durationInFrames: frameCount, captions: true }],
    captions: { enabled: true, style: "line", items: [{ scene: "a", start: 1.22, end: 1.28, y: 0.36, text: "A centered caption plate" }] } };
  const longCaptionTimeline = { ...captionTimeline, captions: { ...captionTimeline.captions,
    items: [{ ...captionTimeline.captions.items[0], start: 0.8, end: 1.6 }] } };
  const inheritedPresetTimeline = { ...captionTimeline, captions: { ...captionTimeline.captions, preset: "clean-lower",
    items: [{ ...captionTimeline.captions.items[0], y: 0.347, text: "真实画面细节位于继承的较窄字幕板下方而不是板内。" }] } };
  const cases = [
    { name: "full-screen recovery splits two short dark runs", dark: [28, 48], recovery: [36, 40], expected: clear },
    { name: "19 dark frames exceed 0.6 seconds", dark: [28, 47], expected: [{ from: 28, to: 47, confirmed: true }] },
    { name: "sparse overlay probes still allow a verified dip", dark: [30, 50], boxesAt: (f) => sparse(f) && [art],
      transitions: dip(28, 52), expected: [{ from: 30, to: 50, confirmed: true, expected: "dip" }] },
    { name: "a dip does not excuse blackout beyond its interval", dark: [30, 50], boxesAt: (f) => sparse(f) && [art],
      transitions: dip(31, 52), expected: [{ from: 30, to: 50, confirmed: true }] },
    { name: "an unprobed caption does not split a blackout", dark: [28, 48], text: [36, 40], expected: [unresolved(28, 48)] },
    { name: "a measured bright frame splits the possible run", dark: [28, 48], text: [36, 40],
      boxesAt: (f) => f === 38 ? [] : sparse(f), expected: clear },
    { name: "a possible run at the threshold is not reported", dark: [29, 47], text: [36, 40], expected: clear },
    { name: "an uncertain dip is attributed only when the entire interval fits", dark: [30, 50], text: [30, 50],
      boxesAt: (f) => f === 30 || f === 45 ? [caption] : sparse(f), transitions: dip(30, 50),
      expected: [{ ...unresolved(30, 50), expected: "dip" }] },
    { name: "a partly covered uncertain dip remains a finding", dark: [30, 50], text: [30, 50],
      boxesAt: (f) => f === 30 || f === 45 ? [caption] : sparse(f), transitions: dip(30, 49), expected: [unresolved(30, 50)] },
    { name: "legacy bounds-free blackout survives scattered bright overlay pixels", dark: [28, 48],
      scattered: [28, 48], boxesAt: () => undefined, expected: [{ from: 28, to: 48, confirmed: true }] },
    { name: "unprobed localized picture recovery splits a blackout", dark: [28, 48], detail: [36, 40], expected: clear },
    { name: "an unprobed centered caption plate does not split a blackout", dark: [28, 48], plate: [36, 40],
      timeline: captionTimeline, expected: [unresolved(28, 48)] },
    { name: "detail outside an active caption band can still split a blackout", dark: [28, 48], plate: [36, 40], lowerDetail: [36, 40],
      timeline: captionTimeline, expected: clear },
    { name: "scattered highlights under an active caption do not clear an unprobed blackout", dark: [28, 48], scattered: [28, 48],
      boxesAt: () => undefined, timeline: longCaptionTimeline, expected: [unresolved(28, 48)] },
    { name: "picture beside a short caption still splits the blackout", dark: [28, 48], plate: [36, 40], sideDetail: [36, 40],
      timeline: captionTimeline, expected: clear },
    { name: "picture below a caption using the project preset splits the blackout", dark: [28, 48], presetEdge: [36, 40],
      timeline: inheritedPresetTimeline, expected: clear },
  ];
  for (const { name, dark, recovery, text, scattered, detail, plate, lowerDetail, sideDetail, presetEdge, boxesAt = sparse, transitions, timeline, expected } of cases) await t.test(name, async () => {
    const within = (f, interval) => interval && f >= interval[0] && f < interval[1];
    const picture = (f) => {
      const pixels = frame(within(f, dark) && !within(f, recovery) ? 0 : 120, 64 * 36);
      if (within(f, text)) for (let y = 26; y < 31; y++) pixels.fill(200, y * 64 + 14, y * 64 + 50);
      if (within(f, scattered)) {
        for (const y of [2, 4, 30, 32]) for (let x = 18; x < 50; x += 2) pixels[y * 64 + x] = 160;
      }
      if (within(f, detail)) for (let y = 12; y < 24; y++) pixels.fill(90, y * 64 + 24, y * 64 + 40);
      if (within(f, plate)) for (let y = 13; y < 16; y++) pixels.fill(180, y * 64 + 21, y * 64 + 43);
      if (within(f, lowerDetail)) for (let y = 20; y < 25; y++) pixels.fill(90, y * 64 + 24, y * 64 + 40);
      if (within(f, sideDetail)) for (let y = 13; y < 17; y++) pixels.fill(90, y * 64 + 5, y * 64 + 16);
      if (within(f, presetEdge)) pixels.fill(90, 16 * 64 + 20, 16 * 64 + 44);
      return pixels;
    };
    const coarse = Array.from({ length: frameCount / step }, (_, i) => i * step);
    const candidates = analyzeFrames(coarse.map(picture), fps / step, QC_DEFAULTS, coarse.map(boxesAt)).black;
    assert.deepEqual(candidates, [[1, 2]]);
    const read = async (_, __, pick) => Array.from({ length: frameCount }, (_, i) => i).filter(pick).map(picture);
    assert.deepEqual(await verifyBlackRuns({ candidates, fps, step, frameCount, luma, maxRun, boxesAt, transitions, timeline, read }), expected);
  });
});

test("only moving overlays are masked from freeze checks, with explicit missing-probe fallback", () => {
  const pictures = Array.from({ length: 24 }, (_, i) => {
    const pixels = frame(80, 64 * 36);
    pixels.fill(i % 3 * 100, 0, 192);
    return pixels;
  });
  const boxes = pictures.map(() => [[0, 0, 1, 3 / 36]]);
  assert.deepEqual(analyzeFrames(pictures, 2, QC_DEFAULTS, boxes).frozen, [[1, 12]]);
  assert.deepEqual(analyzeFrames(pictures, 2).frozen, []);
  assert.equal(analyzeFrames(pictures, 2).pictureCoverage[0].coverage, null);
  const moving = pictures.map((_, i) => frame(80 + i, 64 * 36));
  assert.deepEqual(analyzeFrames(moving, 2, QC_DEFAULTS, boxes).frozen, []);
});

test("analyzeFrames finds interior black runs and long frozen segments", () => {
  const fps = 2;
  const frames = [];
  for (let i = 0; i < 40; i++) frames.push(frame(i < 4 ? 100 + i * 10 : i < 8 ? 0 : 128)); // motion, black 2s, then frozen 16s
  const r = analyzeFrames(frames, fps, QC_DEFAULTS);
  assert.equal(r.black.length, 1);
  assert.deepEqual(r.black[0], [2, 4]);
  assert.ok(r.frozen.some(([a, b]) => b - a > QC_DEFAULTS.frozen.maxRun));
  assert.ok(r.staticRatio > 0.5);
});

test("black-frame QC separates dark content from near-black noise", () => {
  const dark = Uint8Array.from({ length: 64 * 36 }, (_, i) => i >= 16 * 64 + 24 && i < 16 * 64 + 36 ? 52 : 4);
  const blank = Uint8Array.from({ length: 64 * 36 }, (_, i) => i === 0 ? 48 : i % 5);
  const report = analyzeFrames([frame(80), frame(80), dark, dark, blank, blank, frame(80), frame(80)], 2);
  assert.ok(report.means[2] < QC_DEFAULTS.black.luma);
  assert.deepEqual(report.black, [[2, 3]]);
});

test("caption and watermark pixels do not make a black picture visible", () => {
  const marks = (i) => {
    const x = i % 64, y = Math.floor(i / 64);
    return ((y >= 29 && y < 32 && x >= 20 && x < 44) || (y < 3 && x >= 53)) && i % 2 === 0;
  };
  const dark = Uint8Array.from({ length: 64 * 36 }, (_, i) => marks(i) ? 160 : i % 5);
  const report = analyzeFrames([frame(80), frame(80), dark, dark, frame(80), frame(80)], 2);
  assert.deepEqual(report.black, [[1, 2]]);
});

test("black-frame QC sees a dark subject even at either edge of the picture", () => {
  const subject = (top) => Uint8Array.from({ length: 64 * 36 }, (_, i) => {
    const x = i % 64, y = Math.floor(i / 64);
    return x >= 27 && x < 34 && y >= top && y < top + 5 ? 33 : 2;
  });
  const report = analyzeFrames([frame(80), frame(80), subject(2), subject(2), subject(29), subject(29), frame(80), frame(80)], 2);
  assert.deepEqual(report.black, []);
  const watermark = [[0.8, 0.02, 0.97, 0.12]];
  assert.deepEqual(analyzeFrames([frame(80), frame(80), subject(2), subject(2), subject(29), subject(29), frame(80), frame(80)],
    2, QC_DEFAULTS, [[], [], watermark, watermark, watermark, watermark, []]).black, []);
});

test("measured caption and watermark boxes expose the previously missed 1.0–2.5s black stretch", () => {
  const light = Buffer.alloc(64 * 36, 90), captioned = Buffer.alloc(64 * 36);
  for (let x = 22; x < 43; x++) {
    captioned[30 * 64 + x] = 110;
    if (x % 4 === 0) captioned[29 * 64 + x] = 120;
  }
  captioned.fill(180, 64 + 54, 64 + 62);
  const boxes = [[22 / 64, 29 / 36, 43 / 64, 30 / 36], [54 / 64, 1 / 36, 62 / 64, 2 / 36]];
  const samples = [light, light, captioned, captioned, captioned, light, light];
  assert.deepEqual(analyzeFrames(samples, 2).black, []);
  assert.deepEqual(analyzeFrames(samples, 2, QC_DEFAULTS, [[], [], boxes, boxes, boxes, [], []]).black, [[1, 2.5]]);
  assert.deepEqual(analyzeFrames(samples, 2).black, [], "masking does not mutate decoded frames");
});

test("masking the watermark preserves the dark SpaceX IPO quote", () => {
  // A 64×36 grayscale sample from 81.0s in the original SpaceX IPO cut.
  const encoded = readFileSync(new URL("./fixtures/spacex-ipo-quote-gray.b64", import.meta.url), "utf8");
  const quote = inflateSync(Buffer.from(encoded, "base64"));
  const light = frame(90, quote.length);
  const mark = [[0.78, 0.015, 0.99, 0.10]];
  const report = analyzeFrames([light, light, quote, quote, quote, light, light], 2,
    QC_DEFAULTS, [[], [], mark, mark, mark, [], []]);
  assert.ok(report.means[2] < QC_DEFAULTS.black.luma);
  assert.deepEqual(report.black, []);
});

test("analyzeFrames compares against the frame one window back, so slow drift is motion", () => {
  const fps = 2;
  // One more pixel brightens each sample: mean diff 0.5 vs the previous sample (< 0.6), 1.0 vs two back.
  const drift = Array.from({ length: 40 }, (_, i) => Uint8Array.from({ length: 64 }, (_, j) => (j < i ? 132 : 100)));
  const lagged = analyzeFrames(drift, fps, QC_DEFAULTS);
  const adjacent = analyzeFrames(drift, fps, { ...QC_DEFAULTS, frozen: { ...QC_DEFAULTS.frozen, window: 0.5 } });
  assert.equal(lagged.staticRatio, 0);
  assert.ok(adjacent.staticRatio > 0.9);
});

test("bundled FFmpeg QC samples the same frames as the PNG pipeline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-"));
  try {
    const video = join(dir, "cut.mp4"), png = join(dir, "png"), outDir = join(dir, "qc");
    mkdirSync(png);
    for (let i = 0; i < 32; i++) {
      const luma = i >= 8 && i < 16 ? 0 : 60 + i * 4;
      writeFileSync(join(dir, `in${String(i).padStart(2, "0")}.png`), grayPng(64, 36, frame(luma, 64 * 36)));
    }
    await ffmpeg(["-framerate", "8", "-start_number", "0", "-i", join(dir, "in%02d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
    await ffmpeg(["-i", video, "-an", "-vf", "scale=64:36,format=gray", "-c:v", "png", "-f", "image2", join(png, "%05d.png")]);
    const legacy = readdirSync(png).sort().filter((_, i) => i % 4 === 0)
      .map((file) => decodeGrayPng(readFileSync(join(png, file))).pixels);
    const samples = await sampleGrayFrames(video, 4);
    assert.deepEqual(samples.map((x) => new Uint8Array(x)), legacy);
    const timeline = { width: 64, height: 36, fps: 8, duration: 4, scenes: [{ id: "one", type: "test", start: 0, duration: 4, lines: [{ start: 0.5, end: 2.5 }] }] };
    timeline.soundDirection = { version: 1, listening: "not_checked", scenes: [] };
    timeline.sfx = Array.from({ length: 8 }, (_, i) => ({
      sound: i % 2 ? "click" : "click-01", resolvedSound: "click-01", at: i < 6 ? i * 0.5 : i - 1,
      duration: 0.1, volume: i === 5 ? 0 : 0.5,
    }));
    writeQcBounds(video, { step: 4, samples: Array.from(samples, () => []), voiceFallback: { model: "stock", voice: "白桦", fallbackFor: { model: "clone" } },
      sfxRepeats: repeatedSfx(timeline, 0, timeline.duration) });
    const bounds = readQcBounds(video);
    timeline.sfx = timeline.sfx.map((cue) => ({ ...cue, resolvedSound: "new-cut-sound" }));
    const report = await runQc({ video, timeline, outDir, bounds, readVoice: (file) => readWav(join(dir, file)) });
    assert.equal(report.verdict, "fail");
    assert.equal(report.checks.find((c) => c.id === "sound-direction-listening").status, "not_checked");
    assert.deepEqual(report.checks.find((c) => c.id === "black-frames"), { id: "black-frames", status: "fail", detail: "1.0–2.0s" });
    assert.deepEqual(report.checks.find((c) => c.id === "silence-in-narration"), { id: "silence-in-narration", status: "fail", detail: "silent or missing voice stem: 0.5–2.5s" });
    assert.deepEqual(report.checks.find((c) => c.id === "voice-fallback"), { id: "voice-fallback", status: "warn", detail: 'used stock voice "白桦" (stock) instead of the requested clone (clone)' });
    assert.deepEqual(report.checks.find((c) => c.id === "sfx-repeat"), { id: "sfx-repeat", status: "warn", detail: "click-01 ×5 (more than 4 uses of the same effect)" });
    assert.equal(report.frames.length, 1);
    assert.deepEqual(readdirSync(outDir).sort(), ["findings", "frames"]);
    assert.deepEqual(report.visual.findings[0].files.map((f) => f.frame), [8, 11, 15]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("dense blackout verification uses the decoded frame count for variable-rate video", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-vfr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const video = join(dir, "cut.mp4");
  for (const [name, luma] of [["black", 0], ["light", 120]]) {
    writeFileSync(join(dir, `${name}.png`), grayPng(64, 36, frame(luma, 64 * 36)));
  }
  const list = join(dir, "frames.ffconcat");
  writeFileSync(list, Array.from({ length: 35 }, (_, i) =>
    `file ${i >= 14 && i < 22 ? "black" : "light"}.png\noption framerate 10\nduration ${i === 7 ? 2.1 : 0.1}\n`).join(""));
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list,
    "-fps_mode", "vfr", "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
  const { streams, format } = await ffprobe(video);
  assert.equal(Number(streams[0].nb_frames), 35);
  assert.deepEqual(analyzeFrames(await sampleGrayFrames(video, 5), 2).black, [[3.5, 4.5]]);
  const timeline = { width: 64, height: 36, fps: 10, duration: Number(format.duration), scenes: [] };
  const report = await runQc({ video, timeline, outDir: join(dir, "qc"), bounds: { step: 5, samples: [[]] } });
  assert.equal(report.checks.find(({ id }) => id === "black-frames").status, "fail");
  assert.deepEqual(report.visual.blackAudit, [{ from: 34, to: 42, confirmed: true }]);
});

test("a sub-threshold dip passes the black-frames gate", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-short-dip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fps = 8, video = join(dir, "cut.mp4");
  for (const [name, luma] of [["black", 0], ["light", 120]]) {
    writeFileSync(join(dir, `${name}.png`), grayPng(64, 36, frame(luma, 64 * 36)));
  }
  const list = join(dir, "frames.ffconcat");
  writeFileSync(list, Array.from({ length: 32 }, (_, i) =>
    `file ${i >= 14 && i < 18 ? "black" : "light"}.png\noption framerate ${fps}\n`).join(""));
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
  const decoded = await sampleGrayFrames(video, 1);
  assert.deepEqual(runs(decoded.map((pixels) => pixels.every((v) => v < 10)), 1), [[14, 18]]);
  const timeline = { width: 64, height: 36, fps, duration: 4, totalFrames: 32, scenes: [
    { id: "a", type: "title", from: 0, start: 0, duration: 2, durationInFrames: 16 },
    { id: "b", type: "title", from: 16, start: 2, duration: 2, durationInFrames: 16,
      transitionIn: { type: "dip", frames: 6, lead: 3 } },
  ] };
  const bounds = { step: 1, samples: decoded.map(() => []) };
  const report = await runQc({ video, timeline, bounds, outDir: join(dir, "qc"), thresholds: { sampleFps: fps } });
  assert.deepEqual(report.checks.find(({ id }) => id === "black-frames"), { id: "black-frames", status: "pass", detail: "none" });
  assert.deepEqual(report.visual.blackAudit, []);
});

test("attributed dip blackouts warn without overlay probes and fail with them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-black-policy-"));
  try {
    const video = join(dir, "cut.mp4");
    for (let i = 0; i < 32; i++) {
      writeFileSync(join(dir, `in${String(i).padStart(2, "0")}.png`), grayPng(64, 36, frame(i >= 8 && i < 16 ? 0 : 120, 64 * 36)));
    }
    const audio = join(dir, "tone.wav"), sampleRate = 48000;
    const samples = Int16Array.from({ length: 4 * sampleRate }, (_, i) => 6500 * Math.sin(2 * Math.PI * 1000 * i / sampleRate));
    writeWav(audio, { channels: 1, sampleRate, samples });
    await ffmpeg(["-framerate", "8", "-i", join(dir, "in%02d.png"), "-i", audio, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
    const timeline = { width: 64, height: 36, fps: 8, duration: 4, scenes: [
      { id: "a", type: "title", from: 0, start: 0, duration: 1.5, durationInFrames: 12 },
      { id: "b", type: "title", from: 12, start: 1.5, duration: 2.5, durationInFrames: 20,
        transitionIn: { type: "dip", frames: 10, lead: 5 } },
    ] };
    const cases = [
      { name: "no sidecar", status: "warn" },
      { name: "missing samples", status: "warn", bounds: { step: 4, samples: [null, null] } },
      { name: "recorded empty positions", status: "fail", bounds: { step: 4, samples: [[], [], [], [], [], [], [], []] } },
    ];
    for (const { name, bounds, status } of cases) {
      const reason = status === "warn" ? "no overlay probes" : undefined;
      const report = await runQc({ video, timeline, bounds, outDir: join(dir, "qc") });
      assert.equal(report.verdict, status, name);
      assert.deepEqual(report.checks.find((c) => c.id === "black-frames"), {
        id: "black-frames", status, detail: reason ? `1.0–2.0s (${reason})` : "1.0–2.0s",
      }, name);
      const [finding] = report.visual.findings;
      assert.equal(finding.status, status, name);
      assert.equal(finding.reason, reason, name);
      assert.equal(finding.expected, "dip", name);
      assert.deepEqual([finding.from, finding.to, (finding.to - finding.from) / timeline.fps], [8, 16, 1], name);
      assert.deepEqual(finding.files.map(({ frame }) => frame), [8, 11, 15], name);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function withLoggedQcRender({ fps, frames, timeline, blackout, partial, copied, windowsPaths, name = "demo", usage }, check) {
  const root = mkdtempSync(join(tmpdir(), "ov-command-qc-"));
  try {
    const out = join(root, "out"), file = join(out, "versions", "v1.mp4");
    mkdirSync(join(out, "versions"), { recursive: true });
    mkdirSync(join(root, "plan"));
    writeFileSync(join(root, "onevideo.json"), JSON.stringify({ name }));
    for (let i = 0; i < frames; i++) {
      const luma = blackout && i >= blackout[0] && i < blackout[1] ? 0 : 120;
      writeFileSync(join(root, `in${String(i).padStart(3, "0")}.png`), grayPng(64, 36, frame(luma, 64 * 36)));
    }
    await ffmpeg(["-framerate", String(fps), "-i", join(root, "in%03d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
    const alias = join(out, `${name}${partial ? ".part" : ""}.mp4`);
    if (copied) writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from([0, 0, 0, 9, 102, 114, 101, 101, 0])]));
    if (usage) writeQcBounds(file, { step: fps, samples: [[]], usage });
    const entry = recordRender({ root, paths: { out }, config: {} }, {
      v: 1, file, timeline: timelineHash(timeline), sha256: fileSha256(file), part: Boolean(partial), offset: partial ? partial[0] / fps : 0,
      frames: partial ?? [0, frames - 1],
    }, { alias });
    if (windowsPaths) {
      const windows = (path) => path.replaceAll("/", "\\");
      writeFileSync(join(out, "renders.json"), JSON.stringify({ renders: [{ ...entry, file: windows(entry.file), alias: windows(entry.alias) }] }));
    }
    if (copied) {
      rmSync(alias);
      copyFileSync(file, alias);
    }
    const cli = new URL("../cli/onevideo.mjs", import.meta.url).pathname;
    await check((tl, { explicit = partial ? "v1" : undefined } = {}) => {
      writeFileSync(join(root, "plan", "timeline.json"), JSON.stringify(tl));
      const run = spawnSync(process.execPath, [cli, "qc", ...(explicit ? ["--video", explicit] : [])], { cwd: root, encoding: "utf8" });
      assert.equal(run.status, 1, run.stderr);
      const report = partial ? join(out, "qc", "v1", "review.json") : join(root, "plan", "review.json");
      return JSON.parse(readFileSync(report, "utf8"));
    }, () => {
      const bytes = readFileSync(alias);
      bytes[bytes.length - 1] ^= 1;
      writeFileSync(alias, bytes);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("main QC preserves personal usage from the rendered cut without the project opt-in", async () => {
  const timeline = { width: 64, height: 36, fps: 10, duration: 1, totalFrames: 10, scenes: [] };
  await withLoggedQcRender({ fps: 10, frames: 10, timeline, usage: "personal" }, (qc) => {
    assert.equal(qc(timeline).usage, "personal");
  });
});

test("main QC verifies a copied cut from a Windows render log", async () => {
  const timeline = { width: 64, height: 36, fps: 10, duration: 1, totalFrames: 10, scenes: [] };
  await withLoggedQcRender({ fps: 10, frames: 10, timeline, copied: true, windowsPaths: true }, (qc) => {
    const review = qc(timeline);
    assert.equal(review.evidence.timelineMatches, true);
    assert.equal(review.subject.version, "out/versions/v1.mp4");
  });
});

test("main QC verifies a copied POSIX cut with a literal backslash in its name", { skip: process.platform === "win32" && "Windows treats literal backslashes as path separators" }, async () => {
  const timeline = { width: 64, height: 36, fps: 10, duration: 1, totalFrames: 10, scenes: [] };
  await withLoggedQcRender({ fps: 10, frames: 10, timeline, copied: true, name: "demo\\part" }, (qc) => {
    const review = qc(timeline);
    assert.equal(review.evidence.timelineMatches, true);
    assert.equal(review.subject.version, "out/versions/v1.mp4");
  });
});

test("a linked dip still hits the black gate; a recompiled main cut cannot borrow its attribution", async () => {
  const timeline = { width: 64, height: 36, fps: 10, duration: 4, totalFrames: 40, scenes: [
    { id: "a", type: "test", from: 0, start: 0, duration: 2, durationInFrames: 20 },
    { id: "b", type: "test", from: 20, start: 2, duration: 2, durationInFrames: 20, transitionIn: { type: "dip", frames: 12, lead: 6 } },
  ] };
  for (const copied of [false, true]) {
    await withLoggedQcRender({ fps: 10, frames: 40, timeline, blackout: [15, 25], copied }, (qc, substituteAlias) => {
      const linked = qc(timeline);
      assert.equal(linked.evidence.timelineMatches, true, copied ? "copied alias" : "hard-linked alias");
      assert.deepEqual(linked.checks.find((c) => c.id === "black-frames"), {
        id: "black-frames", status: "warn", detail: "1.5–2.5s (no overlay probes)",
      });
      assert.deepEqual(linked.evidence.sampling.blackAudit, [{ from: 15, to: 25, confirmed: true, expected: "dip" }]);
      assert.equal(linked.evidence.findings[0].measurement.duration, 1);
      const recompiled = structuredClone(timeline);
      recompiled.scenes[1].transitionIn.frames++;
      const stale = qc(recompiled);
      assert.equal(stale.checks.find((c) => c.id === "black-frames").status, "warn");
      assert.equal(stale.evidence.timelineMatches, false);
      assert.equal(stale.evidence.findings[0].fileFrame, 15);
      assert.equal(stale.evidence.findings[0].status, "warn");
      assert.equal(stale.evidence.findings[0].reason, "no overlay probes");
      assert.equal(stale.evidence.findings[0].scene, undefined);
      if (copied) {
        assert.equal(qc(timeline, { explicit: "out/demo.mp4" }).evidence.timelineMatches, true);
        substituteAlias();
        const unrelated = qc(timeline);
        assert.equal(unrelated.evidence.timelineMatches, false);
        assert.equal(unrelated.checks.find((c) => c.id === "black-frames").status, "warn");
      }
    });
  }
});

test("an older partial render keeps its recorded offset and file cadence after an fps change", async () => {
  const timeline = { width: 64, height: 36, fps: 8, duration: 5, totalFrames: 40, scenes: [
    { id: "a", type: "test", from: 0, start: 0, duration: 2, durationInFrames: 16 },
    { id: "b", type: "test", from: 16, start: 2, duration: 3, durationInFrames: 24, audio: "missing.wav", lines: [{ start: 0.1, end: 0.7 }] },
  ] };
  const recompiled = { ...timeline, fps: 10, totalFrames: 50, scenes: timeline.scenes.map((s) =>
    ({ ...s, from: s.start * 10, durationInFrames: s.duration * 10 })) };
  await withLoggedQcRender({ fps: 8, frames: 24, timeline, partial: [16, 39], blackout: [8, 16] }, (qc) => {
    const stale = qc(recompiled);
    assert.deepEqual(stale.frames.map((f) => f.scene), ["b"]);
    assert.equal(stale.checks.find((c) => c.id === "duration").status, "pass");
    assert.match(stale.checks.find((c) => c.id === "silence-in-narration").detail, /0\.1–0\.7s/);
    assert.equal(stale.evidence.timelineMatches, false);
    assert.equal(stale.evidence.fps, 8);
    assert.equal(stale.evidence.findings[0].measurement.duration, 1);
    assert.deepEqual(stale.evidence.findings[0].evidence.map((sample) => sample.fileFrame), [8, 11, 15]);
  });
});

test("QC reuses exact frame bounds when it samples at a different cadence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ov-qc-bounds-cadence-"));
  try {
    const video = join(dir, "cut.mp4");
    const captioned = frame(0, 64 * 36);
    for (let y = 29; y < 32; y++) captioned.fill(150, y * 64 + 20, y * 64 + 44);
    for (let i = 0; i < 120; i++) {
      const picture = i >= 30 && i < 90 ? captioned : frame(90, 64 * 36);
      writeFileSync(join(dir, `in${String(i).padStart(3, "0")}.png`), grayPng(64, 36, picture));
    }
    await ffmpeg(["-framerate", "30", "-start_number", "0", "-i", join(dir, "in%03d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
    const timeline = { width: 64, height: 36, fps: 30, duration: 4, scenes: [] };
    timeline.sfx = Array.from({ length: 5 }, (_, i) => ({ sound: "new-cut-sound", at: i * 0.5 }));
    const boxes = [[20 / 64, 29 / 36, 44 / 64, 32 / 36]];
    const bounds = { step: 15, samples: [[], [], boxes, boxes, boxes, boxes, [], []] };
    bounds.voice = { provider: "qwen3-tts-local", model: "qwen", revision: "revision", reference: { file: "ref.wav", sha256: "hash" } };
    const report = await runQc({ video, timeline, outDir: join(dir, "qc"), bounds, thresholds: { sampleFps: 1 } });
    assert.deepEqual(report.voice, bounds.voice);
    assert.equal(report.checks.some((c) => c.id === "voice-fallback"), false);
    assert.equal(report.checks.some((c) => c.id === "sfx-repeat"), false);
    assert.deepEqual(report.checks.find((c) => c.id === "black-frames"), { id: "black-frames", status: "fail", detail: "1.0–3.0s" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("QC fails when scheduled speech is present in its stem but missing in the mix", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ov-mix-qc-"));
  try {
    const video = join(dir, "mix.mp4"), audio = "voice.wav", sampleRate = 48000;
    const samples = Int16Array.from({ length: 4 * sampleRate }, (_, i) => 8500 * Math.sin(2 * Math.PI * 1000 * i / sampleRate));
    writeWav(join(dir, audio), { channels: 1, sampleRate, samples });
    const mixed = samples.slice();
    mixed.fill(0, 0.5 * sampleRate, 1.5 * sampleRate);
    writeWav(join(dir, "mix.wav"), { channels: 1, sampleRate, samples: mixed });
    writeFileSync(join(dir, "frame.png"), grayPng(64, 36, frame(80, 64 * 36)));
    await ffmpeg(["-loop", "1", "-framerate", "8", "-i", join(dir, "frame.png"), "-i", join(dir, "mix.wav"), "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
    const timeline = { width: 64, height: 36, fps: 8, duration: 5, scenes: [{ id: "one", type: "test", start: 1, duration: 4, audio, lines: [{ start: 0.6, end: 1.4 }, { start: 2, end: 3 }] }] };
    const report = await runQc({ video, timeline, outDir: join(dir, "qc"), offset: 1, readVoice: (file) => readWav(join(dir, file)) });
    assert.equal(report.checks.find((c) => c.id === "silence-in-narration").status, "pass");
    assert.deepEqual(report.checks.find((c) => c.id === "silence-in-mix-narration"), { id: "silence-in-mix-narration", status: "fail", detail: "0.6–1.4s" });
    assert.equal(report.checks.find((c) => c.id === "dead-air").status, "pass");
    assert.equal(report.verdict, "fail");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
