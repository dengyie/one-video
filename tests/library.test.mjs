import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processSfx, finalizeSfx, resolveSfx, mergeCatalogs, searchCatalog, verifyCatalog, loadCatalog, entryPath } from "../cli/lib/library/catalog.mjs";
import { auditionSfx } from "../cli/lib/library/audition.mjs";
import { readWav } from "../cli/lib/audio/wav.mjs";
import { integratedLoudness } from "../cli/lib/audio/loudness.mjs";
import { transitionSfx, sfxFile, AUTO_TRANSITION_SFX } from "../cli/lib/timeline/index.mjs";
import { ROOT } from "./helpers.mjs";

const tone = (sec, amp, { lead = 0, sr = 48000 } = {}) => {
  const n = Math.round(sec * sr), l = Math.round(lead * sr), s = new Int16Array((n + l) * 2);
  for (let i = 0; i < n; i++) { const v = Math.round(amp * 32767 * Math.sin((2 * Math.PI * 1000 * i) / sr)); s[(l + i) * 2] = v; s[(l + i) * 2 + 1] = v; }
  return { samples: s, sampleRate: sr, channels: 2 };
};
const monoOf = (w) => { const m = new Float32Array(w.samples.length / 2); for (let i = 0; i < m.length; i++) m[i] = (w.samples[2 * i] + w.samples[2 * i + 1]) / 2; return m; };

test("documentary verification can split a long read into cued bars and a short evidence card", async () => {
  const { fillRecipe, loadRecipes } = await import("../cli/lib/library/catalog.mjs");
  const { compileTimeline } = await import("../cli/lib/timeline/compile.mjs");
  const { rhythmGate, schemaGate, screenEvents } = await import("../cli/lib/review/gates.mjs");
  const recipes = loadRecipes();
  const fill = (name, id, vars) => {
    const { missing, scenes } = fillRecipe(recipes.find((r) => r.name === name), { id, vars });
    assert.deepEqual(missing, []);
    assert.deepEqual(schemaGate("storyboard", { scenes }), []);
    return scenes[0];
  };
  const reveal = fill("documentary-verify-reveal", "date-values", {
    title: "距离发射日多少天？", unit: "日历日",
    bars: JSON.stringify([{ label: "登月", value: 4, cue: "first" }, { label: "溅落", value: 8, cue: "second" }]),
    first_cue: "登月相差四天", second_cue: "溅落相差八天",
    first_claim: "landing-offset", first_shows: "登月相差四天。", second_claim: "return-offset", second_shows: "溅落相差八天。",
  });
  const verify = fill("documentary-verify", "dates", {
    question: "日期差还是飞行时长？", measure: "日期差", measure_basis: "从发射日算", measure_reading: "登月 +4 天 · 溅落 +8 天",
    measure_cue: "这是日历日期差", other: "精确航时", other_basis: "按时分秒计", other_reading: "本片不比较",
    caveat_cue: "不是精确航时", source: "数据来源：NASA", scope: "口径：日历日期差", claim: "landing-offset",
    shows: "登月为发射日后第四个日历日。", caveat_claim: "return-offset", caveat_shows: "溅落为第八个日历日，不是精确航时。",
  });
  const dataLines = [
    { text: "登月相差四天，以发射日期为起点。", start: 0.5, end: 3.2 },
    { text: "溅落相差八天，返航也计在这八天里。", start: 3.75, end: 7.15 },
  ];
  const verifyLines = [
    { text: "这是日历日期差。", start: 0.65, end: 1.95 },
    { text: "不是精确航时。", start: 2.35, end: 3.5 },
  ];
  const compile = (scenes, tracks) => {
    const script = { scenes: scenes.map(({ id }, i) => ({ id, lines: tracks[i].map((l) => l.text) })) };
    const timings = { scenes: Object.fromEntries(scenes.map(({ id }, i) => [id, { lines: tracks[i], duration: tracks[i].at(-1).end + 0.1 }])) };
    const { timeline, errors } = compileTimeline({ config: { aspect: "16:9" }, storyboard: { scenes }, script, timings });
    assert.deepEqual(errors, []);
    return timeline;
  };
  const single = compile([verify], [[...dataLines, ...verifyLines.map((l) => ({ ...l, start: l.start + 7.9, end: l.end + 7.9 }))]]);
  assert.ok(rhythmGate(single, {}).some((i) => i.msg.includes("nothing new on screen")));

  const paired = compile([reveal, verify], [dataLines, verifyLines]);
  assert.deepEqual(paired.scenes.map((s) => s.type), ["bar-compare", "compare"]);
  assert.deepEqual(screenEvents(paired).filter((e) => e.what === "cue").map((e) => e.scene), [reveal.id, reveal.id, verify.id, verify.id]);
  assert.deepEqual(rhythmGate(paired, {}), []);
});

test("processSfx trims leading silence, caps length with a fade, hits the loudness target", () => {
  const res = processSfx(tone(5, 0.05, { lead: 0.5 }), { maxDuration: 2 });
  assert.ok(Math.abs(res.duration - 2.005) < 0.01);
  const lufs = integratedLoudness(monoOf(res.wav), 48000, { fullScale: 32768 });
  assert.ok(Math.abs(lufs - -20) < 0.6, `lufs ${lufs}`);
  assert.ok(res.peakDb <= -1.4);
  assert.equal(res.wav.samples.at(-1), 0);
  // Sub-400 ms clicks are measured as one block, so they normalize too.
  const click = processSfx(tone(0.05, 0.02));
  assert.ok(Number.isFinite(click.measured) && click.peakDb > -20);
  assert.throws(() => processSfx(tone(0, 0, { lead: 1 })), /silent/);
});

test("finalizeSfx attenuates intersample peaks and trims only opted-in quiet tails", async () => {
  const sampleRate = 48000;
  const samples = Int16Array.from({ length: 24000 }, (_, i) =>
    i < 9600 ? (i % 4 === 0 || i % 4 === 3 ? 27000 : -27000) : 0);
  const wav = { samples, sampleRate, channels: 1 };
  const untrimmed = await finalizeSfx(wav);
  const trimmed = await finalizeSfx(wav, { trimTail: true });
  assert.equal(untrimmed.duration, 0.5);
  assert.equal(trimmed.duration, 0.225);
  assert.equal(trimmed.limited, true);
  assert.ok(trimmed.peakDb < -4);
  assert.equal(trimmed.wav.samples.at(-1), 0);
  assert.equal(wav.samples[0], 27000);
});

test("resolveSfx: id, category default, fallback when the default is on another host", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-lib-"));
  process.env.ONEVIDEO_LIBRARY_EXT = root;
  mkdirSync(join(root, "sfx"), { recursive: true });
  writeFileSync(join(root, "sfx", "b.wav"), "x");
  const catalog = { defaults: { hit: "hit-01" }, entries: [
    { id: "hit-01", category: "hit", store: "ext", file: "sfx/a.wav" },
    { id: "hit-02", category: "hit", store: "ext", file: "sfx/b.wav", note: "Heavy door" },
  ] };
  assert.deepEqual(resolveSfx("hit", catalog), { entry: catalog.entries[1], fallback: true });
  assert.equal(resolveSfx("hit-01", catalog), null);
  assert.equal(resolveSfx("hit-02", catalog).fallback, false);
  assert.equal(resolveSfx("nope", catalog), null);
  writeFileSync(join(root, "sfx", "a.wav"), "x");
  assert.equal(resolveSfx("hit", catalog).entry.id, "hit-01");
  assert.deepEqual(searchCatalog("heavy hit", catalog).map((e) => e.id), ["hit-02"]);
  assert.deepEqual(verifyCatalog({ entries: [{ id: "x", store: "ext", file: "sfx/zz.wav" }, { id: "y", store: "repo", file: "sfx/none/zz.wav" }] }).map((r) => r.status), ["unavailable", "missing"]);
  delete process.env.ONEVIDEO_LIBRARY_EXT;
});

test("mergeCatalogs: union by id, incoming wins, local defaults kept", () => {
  const m = mergeCatalogs({ defaults: { a: "a-01" }, entries: [{ id: "a-01", v: 1 }] }, { defaults: { a: "a-02", b: "b-01" }, entries: [{ id: "a-01", v: 2 }, { id: "b-01" }] });
  assert.deepEqual(m.defaults, { a: "a-01", b: "b-01" });
  assert.deepEqual(m.entries.map((e) => e.v ?? 0), [2, 0]);
});

test("committed catalog: every repo entry exists and matches its hash", () => {
  const res = verifyCatalog(loadCatalog());
  assert.ok(res.length > 0);
  assert.deepEqual(res.filter((r) => r.status === "missing" || r.status === "mismatch"), []);
  assert.deepEqual(res.filter((r) => r.errors?.length), []);
});

test("SFX have ten distinct repo variants per category and searchable structured tags", () => {
  const catalog = loadCatalog();
  const variants = new Map();
  for (const e of catalog.entries.filter((entry) => entry.kind === "sfx")) {
    const hashes = variants.get(e.category) ?? new Set();
    if (e.store === "repo") hashes.add(e.sha256);
    else assert.equal(e.provenance.redistributable, false);
    variants.set(e.category, hashes);
  }
  for (const [category, hashes] of variants) assert.ok(hashes.size >= 10, category);
  assert.ok(searchCatalog("anticipation", catalog).some((e) => e.category === "swell"));
  const e = structuredClone(catalog.entries.find((e) => e.kind === "sfx"));
  e.intensity = 0;
  e.pair = e.id;
  e.store = "repo";
  const [invalid] = verifyCatalog({ entries: [e] });
  assert.equal(invalid.status, "invalid");
  assert.match(invalid.errors.join("; "), /intensity.*redistributable.*invalid pair/);
});

test("SFX audition numbers the matched clips and preserves their samples", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-audition-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = loadCatalog().entries.find((e) => e.id === "click-01");
  const b = loadCatalog().entries.find((e) => e.id === "click-02");
  const c = { ...a, id: "click-99", store: "ext", file: "sfx/missing/click-99.wav" };
  const catalog = { entries: [a, b, c] };
  const result = auditionSfx("click", { catalog, output: join(dir, "preview.wav") });
  assert.deepEqual(result.entries.map((e) => e.id), ["click-01", "click-02"]);
  assert.deepEqual(result.unavailable, ["click-99"]);
  const wav = readWav(result.output);
  assert.deepEqual([wav.sampleRate, wav.channels], [48000, 2]);
  const aSamples = readWav(entryPath(a)).samples;
  const bSamples = readWav(entryPath(b)).samples;
  const first = 48000 * 2 * 0.32;
  const markerB = first + aSamples.length + 48000 * 2 * 0.28;
  const second = markerB + 48000 * 2 * 0.4;
  assert.ok(wav.samples.slice(0, first).some((value) => value > 4000));
  assert.ok(wav.samples.slice(markerB + 48000 * 2 * 0.08, second).some((value) => value > 4000));
  assert.deepEqual(wav.samples.slice(first, first + aSamples.length), aSamples);
  assert.deepEqual(wav.samples.slice(second, second + bSamples.length), bSamples);
  assert.throws(() => auditionSfx("no-such-effect", { catalog }), /no SFX matches/);
});

test("transition sfx: auto map, per-type map, synth: names map to safe files", () => {
  assert.equal(transitionSfx("auto", "whip"), AUTO_TRANSITION_SFX.whip);
  assert.equal(transitionSfx("auto", "fade"), null);
  assert.equal(transitionSfx("auto", "cut"), null);
  assert.equal(sfxFile("synth:tick"), "sfx/synth-tick.wav");
  assert.equal(sfxFile("impact-02"), "sfx/impact-02.wav");
});

test("cutClip trims a video window to silent ≤1080p H.264", async () => {
  const { cutClip } = await import("../cli/lib/assets/index.mjs");
  const { ffmpeg, ffprobe } = await import("../cli/lib/core/ffmpeg.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-clip-"));
  const src = join(dir, "src.mp4"), out = join(dir, "out.mp4");
  await ffmpeg(["-y", "-f", "lavfi", "-i", "nullsrc=size=2560x1440:rate=25:duration=4", "-f", "lavfi", "-i", "sine=duration=4", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", src]);
  const res = await cutClip(src, out, [1, 2]);
  assert.deepEqual([res.width, res.height], [1920, 1080]);
  assert.ok(Math.abs(res.duration - 2) < 0.15, `duration ${res.duration}`);
  const streams = (await ffprobe(out)).streams;
  assert.equal(streams.filter((s) => s.codec_type === "audio").length, 0);
  assert.equal(streams.find((s) => s.codec_type === "video").codec_name, "h264");
});

test("clipFrames extracts a 30fps JPEG sequence the timeline can count", async () => {
  const { cutClip, clipFrames, countFrames, framesDir } = await import("../cli/lib/assets/index.mjs");
  const { ffmpeg } = await import("../cli/lib/core/ffmpeg.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-frames-"));
  const src = join(dir, "src.mp4"), out = join(dir, "clip.mp4"), seq = join(dir, framesDir("clip.mp4"));
  assert.equal(framesDir("assets/x.MP4"), "assets/x.frames");
  assert.equal(countFrames(seq), 0);
  await ffmpeg(["-y", "-f", "lavfi", "-i", "nullsrc=size=640x360:rate=25:duration=3", "-c:v", "libx264", "-preset", "ultrafast", src]);
  await cutClip(src, out, [0, 2]);
  const n = await clipFrames(out, seq);
  assert.ok(Math.abs(n - 60) <= 1, `frames ${n}`);
  assert.equal(countFrames(seq), n);
  assert.equal(await clipFrames(out, seq), n, "re-extraction replaces the old sequence");
});

test("recipes: every recipe fills to a valid storyboard", async () => {
  const { loadRecipes, fillRecipe, recipeSlots } = await import("../cli/lib/library/catalog.mjs");
  const { schemaGate } = await import("../cli/lib/review/gates.mjs");
  const recipes = loadRecipes();
  assert.ok(recipes.length >= 10);
  for (const r of recipes) {
    assert.ok(r.name && r.title && r.description, `${r.name}: name/title/description`);
    const vars = Object.fromEntries(recipeSlots(r).map((k) => [k, k === "corners" ? "[[0.4,0.2],[0.6,0.2],[0.6,0.8],[0.4,0.8]]" : k === "grade" ? "archival-clean" : "a"]));
    if ("bars" in vars) vars.bars = JSON.stringify([{ label: "A", value: 1, cue: "first" }, { label: "B", value: 2, cue: "second" }]);
    const { scenes, missing } = fillRecipe(r, { id: "x", vars });
    assert.deepEqual(missing, []);
    assert.equal(scenes[0].id, "x");
    assert.deepEqual(schemaGate("storyboard", { scenes }), [], r.name);
  }
  const { missing } = fillRecipe(recipes[0], {});
  assert.ok(missing.length > 0);
});

test("field journal's evidence and detail are editable recipes with real storyboard inputs", async () => {
  const { loadRecipes, fillRecipe } = await import("../cli/lib/library/catalog.mjs");
  const { schemaGate } = await import("../cli/lib/review/gates.mjs");
  const { scenes } = JSON.parse(readFileSync(join(ROOT, "examples", "field-journal", "plan", "storyboard.json"), "utf8"));
  const recipes = loadRecipes();
  for (const [id, vars] of [
    ["evidence", { title: "风速记录", context: "外港观测点 · km/h · 虚构数据", series: "外港风速", note: "午间阵风 · 86" }],
    ["detail", { title: "同一时间，两处读数", context: "12:00 · km/h · 同刻读数", sheltered: "背风湾", exposed: "外港" }],
  ]) {
    const filled = fillRecipe(recipes.find(({ name }) => name === `field-journal-${id}`), { id, vars });
    assert.deepEqual(filled.missing, []);
    assert.deepEqual(schemaGate("storyboard", { scenes: filled.scenes }), []);
    assert.deepEqual(filled.scenes, [scenes.find((s) => s.id === id)]);
  }
});

test("documentary evidence recipes fill the P0 baseline's locate, reveal and verify shots and pass validate", async () => {
  const { loadRecipes, fillRecipe } = await import("../cli/lib/library/catalog.mjs");
  const { schemaGate } = await import("../cli/lib/review/gates.mjs");
  const { checkProject } = await import("../cli/lib/review/check.mjs");
  const { loadProject } = await import("../cli/lib/core/project.mjs");
  const recipes = loadRecipes();
  const fill = (name, id, vars) => {
    const filled = fillRecipe(recipes.find((r) => r.name === name), { id, vars });
    assert.deepEqual(filled.missing, [], name);
    assert.deepEqual(schemaGate("storyboard", { scenes: filled.scenes }), [], name);
    return filled.scenes[0];
  };
  const launch = fill("documentary-locate", "launch", {
    asset: "launch-film", grade: "archival-clean", source: "NASA 档案实拍", place: "发射台 E-8 摄影机", date: "1969-07-16",
    claim: "launch-date", shows: "发射档案实拍和 NASA 发射日期来源条。",
  });
  const bootprint = fill("documentary-reveal", "bootprint", {
    asset: "bootprint-photo", grade: "archival-mono", source: "NASA 月面照片", catalog: "档案编号 AS11-40-5877",
    detail_cue: "靴底的纹路", claim: "bootprint-photo", shows: "NASA 原始靴印照片及其档案编号。",
  });
  const dates = fill("documentary-verify", "dates", {
    question: "日期差还是飞行时长？", measure_cue: "日期相差4天", caveat_cue: "这里比较的是日期",
    measure: "日期差", measure_basis: "按日历日计 · 以 7 月 16 日为起点", measure_reading: "登月 +4 天 · 溅落 +8 天",
    other: "精确航时", other_basis: "按发射到溅落的时分秒计", other_reading: "本片未作比较",
    source: "数据来源：NASA", scope: "口径：日历日期差，不是精确飞行时长", claim: "landing-offset", shows: "相对发射日，7 月 20 日登月的日期差为 4 天。",
    caveat_claim: "return-offset", caveat_shows: "同一日历口径下 7 月 24 日溅落为 +8 天，并注明不是精确航时。",
  });
  assert.equal(launch.overlays[0].subtitle, "发射台 E-8 摄影机 · 1969-07-16");
  assert.deepEqual(launch.props.grade, { preset: "archival-clean" });
  assert.equal(bootprint.cues.detail, "靴底的纹路");
  assert.ok(bootprint.shots.some((s) => s.cue === "detail" && s.zoom > 1));
  assert.equal(dates.props.right.cue, "caveat");
  assert.match(dates.overlays[0].subtitle, /口径/);

  const dir = mkdtempSync(join(tmpdir(), "onevideo-p3b-"));
  try {
    cpSync(join(ROOT, "examples", "p0-documentary"), dir, { recursive: true });
    const file = join(dir, "plan", "storyboard.json");
    const board = JSON.parse(readFileSync(file, "utf8"));
    const recipe = { launch, bootprint, dates };
    board.scenes = board.scenes.map((s) => recipe[s.id] ?? s);
    writeFileSync(file, JSON.stringify(board, null, 2));
    const { errors } = checkProject(loadProject(dir));
    assert.deepEqual(errors, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
