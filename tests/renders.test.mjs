import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptLegacy, fragmentVideoPath, frameRange, publishedVersion, readRenders, recordRender, resolveVideo, versionFile } from "../cli/lib/publish/renders.mjs";
import { qcBoundsPath, readQcBounds, writeQcBounds } from "../cli/lib/core/qc-bounds.mjs";
import { deliveryStemsPath } from "../cli/lib/core/render-stems.mjs";
import { approveStage, reviewSubject, stageStatus } from "../cli/lib/core/state.mjs";
import { loadProject, pipelineDef, writeJson } from "../cli/lib/core/project.mjs";
import { REMOTION_BIN } from "../cli/lib/core/ffmpeg.mjs";
import { loadCatalog } from "../cli/lib/library/catalog.mjs";
import { portraitStillsSamples } from "../cli/lib/review/preview-samples.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

test("portrait stills sample card endpoints, precise cut neighbours and evidence reveal windows", () => {
  const timeline = { fps: 30, scenes: [
    { id: "opening", type: "title", start: 0, from: 0, duration: 3, durationInFrames: 90, props: {} },
    { id: "proof", type: "focus", start: 3, from: 90, duration: 3, durationInFrames: 90, shots: [{ t: 1.01, cut: true }],
      cues: { evidence: 1.5, tooLate: 2.9 }, props: { regions: [{ cue: "evidence" }, { cue: "tooLate" }] } },
    { id: "closing", type: "title", start: 6, from: 180, duration: 3, durationInFrames: 90, props: {} },
  ] };
  const { frames, coverage } = portraitStillsSamples(timeline, []);
  assert.deepEqual(frames.filter(({ reasons }) => reasons.some((r) => r.startsWith("scene-"))).map((f) => f.frame), [0, 89, 90, 179, 180, 269]);
  assert.deepEqual(frames.filter(({ reasons }) => reasons.includes("before-cut") || reasons.includes("after-cut")).map((f) => f.frame), [120, 121]);
  assert.deepEqual(coverage.filter((c) => c.kind === "cue").map((c) => c.status), ["sampled", "no_stable_frame"]);
  const [mark, late] = coverage.filter((c) => c.kind === "focus-mark");
  assert.ok(mark.frame / 30 >= 3 + 1.5 + 0.7);
  assert.equal(late.status, "no_stable_frame");
  assert.ok(portraitStillsSamples(timeline, [], ["proof"]).frames.every((f) => f.scene === "proof"));
});

test("stills renders without the external effects library or project audio", {
  skip: skipMissingTemplate(REMOTION_BIN, "run npm run setup to install Remotion"),
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-directed-stills-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (...parts) => join(root, ...parts);
  writeJson(p("onevideo.json"), {
    name: "stills", title: "Stills", pipeline: "graphics", style: "vector-flow", aspect: "16:9",
    fiction: true, soundDirection: true, music: { track: "incompetech-stoic-morning" },
    gates: { staticRatioMax: 1, minAssetsPerMinute: 0, goodAssetsPerMinute: 0 },
  });
  writeJson(p("plan", "script.json"), { title: "Stills", scenes: [{ id: "opening", beat: "hook" }] });
  writeJson(p("plan", "storyboard.json"), { scenes: [
    { id: "opening", type: "title", duration: 2, props: { title: "Stills" }, cues: { hook: 0.75 },
      overlays: [{ type: "flash", at: 0.75 }], shots: [{ at: 0 }, { at: 1, zoom: 1.08 }] },
  ] });
  writeJson(p("plan", "timings.json"), { scenes: {} });
  const variants = loadCatalog().entries.filter(({ category }) => category === "boom");
  const external = variants.find(({ store }) => store === "ext");
  writeJson(p("plan", "sfx-lock.json"), { version: 1, motion: {}, sounds: {
    boom: { kind: "catalog", id: external.id, sha256: external.sha256 },
  } });
  const wav = p("public", "sfx", "boom.wav");
  mkdirSync(p("public", "sfx"), { recursive: true });
  copyFileSync(join(ROOT, "library", variants.find(({ store }) => store === "repo").file), wav);
  const jpeg = p("out", "stills", "01-opening.jpg");
  const runStills = () => {
    const env = { ...process.env, ONEVIDEO_LIBRARY_EXT: p("absent-library") };
    const result = spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "stills", "--at", "0.5"], { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(statSync(jpeg).size > 0);
  };
  runStills();
  assert.ok(existsSync(wav));
  rmSync(wav);
  rmSync(jpeg);
  runStills();
  assert.ok(!existsSync(wav));
  assert.ok(!existsSync(p("public", "music")));
  assert.ok(!existsSync(p("plan", "timeline.json")));
});

test("portrait stills capture a detectable focus mark before the next close cue", () => {
  const scene = { id: "proof", type: "focus", start: 0, from: 0, duration: 3, durationInFrames: 90,
    cues: { first: 1, next: 1.9 }, props: { regions: [{ cue: "first" }, { cue: "next" }] } };
  const { coverage } = portraitStillsSamples({ fps: 30, scenes: [scene] }, []);
  const first = coverage.find((c) => c.kind === "focus-mark");
  assert.equal(first.status, "sampled");
  assert.ok(first.frame >= 55 && first.frame <= 57, `mark sampled on frame ${first.frame}`);
});

test("portrait stills wait for earlier regions before sampling an out-of-order focus cue", () => {
  const scene = { id: "proof", type: "focus", start: 0, from: 0, duration: 4, durationInFrames: 120,
    cues: { blocking: 2.4, early: 0.5 }, props: { regions: [{ cue: "blocking" }, { cue: "early" }] } };
  const { coverage } = portraitStillsSamples({ fps: 30, scenes: [scene] }, [{ frame: 73, scene: "proof", reason: "base" }]);
  const marks = coverage.filter((c) => c.kind === "focus-mark");
  assert.deepEqual(marks.map((m) => m.frame), [73, undefined]);
});

test("portrait stills capture both neighbours of an interior canvas camera cut", () => {
  const scene = { id: "canvas", type: "canvas", start: 0, from: 0, duration: 3, durationInFrames: 90,
    props: { path: [{ t: 0.4, cut: true }, { t: 1.01, cut: true }, { t: 2 }] } };
  const { frames } = portraitStillsSamples({ fps: 30, scenes: [scene] }, []);
  assert.deepEqual(frames.filter(({ reasons }) => reasons.some((r) => r.endsWith("-cut"))).map((f) => f.frame), [30, 31]);
});

test("portrait stills sample a canvas cut after an out-of-order snapped stop", () => {
  const scene = { id: "canvas", type: "canvas", start: 0, from: 0, duration: 3, durationInFrames: 90,
    props: { path: [{ t: 0 }, { t: 1.52 }, { t: 1.01, cut: true }, { t: 2 }] } };
  const { frames } = portraitStillsSamples({ fps: 30, scenes: [scene] }, []);
  assert.deepEqual(frames.filter(({ reasons }) => reasons.some((r) => r.endsWith("-cut"))).map((f) => f.frame), [45, 46]);
});

const TL = { fps: 30, duration: 10, scenes: [{ id: "a", from: 0, durationInFrames: 90 }, { id: "b", from: 90, durationInFrames: 120 }, { id: "c", from: 210, durationInFrames: 90 }] };

test("frameRange: scenes, seconds, or nothing", () => {
  assert.deepEqual(frameRange(TL, { scenes: "b" }), [90, 209]);
  assert.deepEqual(frameRange(TL, { scenes: "c,a" }), [0, 299]);
  assert.deepEqual(frameRange(TL, { from: 2, to: 4 }), [60, 119]);
  assert.deepEqual(frameRange(TL, { from: 8 }), [240, 299]);
  assert.equal(frameRange(TL, {}), null);
  assert.throws(() => frameRange(TL, { scenes: "a,zz" }), /unknown scene\(s\): zz/);
  assert.throws(() => frameRange(TL, { from: 5, to: 5 }), /empty range/);
  assert.deepEqual(frameRange(TL, { frames: "60-119" }), [60, 119]);
  assert.deepEqual(frameRange(TL, { frames: "0-9999" }), [0, 299]);
  assert.throws(() => frameRange(TL, { frames: "90" }), /--frames takes/);
  assert.throws(() => frameRange(TL, { frames: "200-100" }), /empty range/);
  // A bare --from parses as true, not as 0.
  assert.throws(() => frameRange(TL, { from: true }), /--from takes seconds/);
  assert.throws(() => frameRange(TL, { to: "soon" }), /--to takes seconds/);
});

function project() {
  const root = mkdtempSync(join(tmpdir(), "ov-renders-"));
  mkdirSync(join(root, "out", "versions"), { recursive: true });
  return { root, config: { name: "demo", render: { keepVersions: 2 } }, paths: { out: join(root, "out") } };
}

function render(p, opts = {}, content) {
  const { v, file } = versionFile(p, opts);
  writeFileSync(file, content ?? `render ${v}`);
  const alias = join(p.paths.out, `demo${opts.part ? ".part" : opts.draft ? ".draft" : ""}.mp4`);
  return recordRender(p, { v, file, draft: Boolean(opts.draft), part: Boolean(opts.part), offset: opts.offset ?? 0, frames: [0, 9], timeline: "h" }, { alias });
}

test("render bounds follow the alias, reject substituted MP4s, and are pruned with the version", () => {
  const p = project();
  const { file, v } = versionFile(p, {});
  const alias = join(p.paths.out, "demo.mp4");
  const voice = { provider: "qwen3-tts-local", model: "qwen", revision: "abc", reference: { file: "ref.wav", sha256: "123" } };
  const bounds = { step: 15, samples: [[], [[0.25, 0.8, 0.75, 0.9]], null],
    voice,
    voiceFallback: { model: "stock", voice: "白桦", fallbackFor: { model: "clone" } } };
  writeFileSync(file, "first");
  const stems = deliveryStemsPath(file);
  mkdirSync(stems);
  writeFileSync(join(stems, "stems.json"), "{}");
  writeQcBounds(file, bounds);
  recordRender(p, { file, v, voice }, { alias });
  assert.deepEqual(readRenders(p)[0].voice, voice);
  assert.deepEqual(readQcBounds(alias), bounds);
  assert.deepEqual(readQcBounds(file), bounds);
  writeFileSync(file, "other");
  assert.equal(readQcBounds(file), null, "same-size replacement must not reuse the bounds");
  render(p);
  assert.equal(existsSync(qcBoundsPath(alias)), false);
  assert.equal(existsSync(stems), true);
  render(p);
  assert.equal(existsSync(qcBoundsPath(file)), false);
  assert.equal(existsSync(stems), false);
});

test("a named fragment retains its main-timeline range after version pruning", (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  const { file, v } = versionFile(p, { part: true });
  const alias = fragmentVideoPath(p, "evidence");
  const frames = [90, 149];
  writeFileSync(file, "fragment");
  writeQcBounds(file, { step: 15, samples: [], timeline: "0123456789ab", aspectCut: { fps: 30, frames, part: true } });
  recordRender(p, { file, v, part: true, frames, offset: 3 }, { alias, keep: 1 });
  render(p);
  render(p);
  assert.equal(existsSync(file), false);
  const selected = resolveVideo(p, alias);
  assert.equal(selected.offset, 3);
  assert.deepEqual(selected.entry.frames, frames);
  assert.equal(selected.entry.part, true);
  assert.equal(selected.entry.aspect, undefined);
  assert.equal(selected.entry.timeline, "0123456789ab");
});

test("recordRender: numbered versions, alias to the newest, old ones pruned but logged", () => {
  const p = project();
  const r1 = render(p, { draft: true });
  assert.equal(r1.file, "out/versions/v1-draft.mp4");
  assert.equal(r1.alias, "out/demo.draft.mp4");
  render(p, { draft: true });
  // The alias is re-pointed, never written through: v1 keeps its own bytes.
  assert.equal(readFileSync(join(p.paths.out, "demo.draft.mp4"), "utf8"), "render 2");
  assert.equal(readFileSync(join(p.paths.out, "versions", "v1-draft.mp4"), "utf8"), "render 1");
  render(p, { part: true, offset: 3 });
  const log = readRenders(p);
  assert.deepEqual(log.map((r) => [r.v, Boolean(r.pruned)]), [[1, true], [2, false], [3, false]]);
  assert.ok(!existsSync(join(p.paths.out, "versions", "v1-draft.mp4")));
  assert.equal(log[2].file, "out/versions/v3-part.mp4");
  assert.equal(log[2].bytes, statSync(join(p.root, log[2].file)).size);
});

test("draft and partial renders do not prune the approved full cut", (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  mkdirSync(join(p.root, "plan"));
  p.paths.state = join(p.root, "plan", "state.json");
  const pipeline = { stages: [{ id: "review", produces: ["plan/review.json"], approval: true }] };
  writeFileSync(join(p.root, "plan", "timeline.json"), "{}");
  const full = render(p);
  writeFileSync(join(p.root, "plan", "review.json"), JSON.stringify({
    subject: { ...reviewSubject(p), version: full.file }, evidence: { timelineMatches: true },
  }));
  approveStage(p, pipeline, "review");
  const draft = render(p, { draft: true });
  render(p, { part: true });
  render(p, { draft: true });
  assert.equal(existsSync(join(p.root, draft.file)), false);
  assert.equal(existsSync(join(p.root, full.file)), true);
  assert.equal(stageStatus(p, pipeline)[0].status, "approved");
  render(p);
  assert.equal(existsSync(join(p.root, full.file)), false);
  assert.equal(stageStatus(p, pipeline)[0].status, "stale");
});

test("resolveVideo: newest, prev, vN, N, a path or an alias", () => {
  const p = project();
  const fallback = join(p.paths.out, "demo.mp4");
  assert.deepEqual(resolveVideo(p, undefined, fallback), { file: fallback, offset: 0, entry: null });
  render(p, {});
  render(p, { part: true, offset: 4.5 });
  assert.equal(resolveVideo(p).entry.v, 2);
  assert.equal(resolveVideo(p).offset, 4.5);
  assert.equal(resolveVideo(p, "prev").entry.v, 1);
  assert.equal(resolveVideo(p, "v1").file, join(p.root, "out/versions/v1.mp4"));
  assert.equal(resolveVideo(p, "2").offset, 4.5);
  assert.equal(resolveVideo(p, join(p.paths.out, "demo.part.mp4")).entry.v, 2);
  assert.equal(resolveVideo(p, "/elsewhere/x.mp4").entry, null);
  assert.throws(() => resolveVideo(p, "v9"), /no render v9/);
  render(p, {});
  assert.throws(() => resolveVideo(p, "v1"), /was pruned/);
  // Archived before it was pruned: point at restore.
  mkdirSync(join(p.root, "plan"), { recursive: true });
  writeFileSync(join(p.root, "plan", "archive.json"), JSON.stringify({ files: { "out/versions/v1.mp4": { pruned: true } } }));
  assert.throws(() => resolveVideo(p, "v1"), /on the drive only: onevideo restore out\/versions\/v1\.mp4/);
});

test("publishing an unversioned main MP4 exports its delivered stems from the adopted version", () => {
  const p = project();
  const main = join(p.paths.out, "demo.mp4");
  writeFileSync(join(p.root, "onevideo.json"), '{"name":"demo"}');
  writeFileSync(main, "custom delivered MP4");
  const bundle = deliveryStemsPath(main);
  mkdirSync(bundle);
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const stems = { videoSha256: hash(readFileSync(main)), tracks: [{ role: "master", file: "master.wav" }] };
  writeFileSync(join(bundle, "stems.json"), JSON.stringify(stems));
  writeFileSync(join(bundle, "master.wav"), "delivered PCM");

  const version = publishedVersion(p, main);
  assert.equal(version, "out/versions/v1.mp4");
  assert.equal(existsSync(bundle), false);
  assert.equal(hash(readFileSync(join(p.root, version))), stems.videoSha256);
  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { stems } from ${JSON.stringify(module.href)}; await stems({ publish: true, video: process.argv[1] });`, version], { cwd: p.root });
  const dir = join(p.paths.out, "publish", "stems");
  assert.equal(readFileSync(join(dir, "master.wav"), "utf8"), "delivered PCM");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "stems.json"), "utf8")), stems);
});

test("publish --stems uses the Remotion export for a Remotion-audio MP4 even with an audio snapshot", (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  writeFileSync(join(p.root, "onevideo.json"), '{"name":"demo"}');
  mkdirSync(join(p.root, "plan"));
  writeFileSync(join(p.root, "plan", "timeline.json"), JSON.stringify({ ...TL, music: { src: "music.wav" } }));
  const { file, v } = versionFile(p, {});
  writeFileSync(file, "legacy delivery");
  const digest = "a".repeat(64);
  const bounds = { step: 15, samples: [], audioDelivery: "remotion",
    audio: { profile: "legacy-shadow", path: `plan/audio/snapshots/${digest}.json`, sha256: digest, frames: [0, 299] } };
  writeQcBounds(file, bounds);
  const alias = join(p.paths.out, "demo.mp4");
  recordRender(p, { v, file }, { alias });
  assert.deepEqual(readQcBounds(alias), bounds);
  const portrait = join(p.paths.out, "demo.9x16.mp4");
  writeFileSync(portrait, "legacy portrait delivery");
  writeQcBounds(portrait, bounds);
  writeFileSync(join(p.root, "plan", "timeline.9x16.json"), JSON.stringify({ ...TL, music: { src: "music.wav" } }));

  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import cp from "node:child_process";
    import { EventEmitter } from "node:events";
    import { readFileSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    cp.spawn = (bin, args) => {
      assert.match(bin, /remotion$/);
      assert.equal(args[0], "render");
      assert.ok(args.includes("--codec=wav"));
      const props = JSON.parse(readFileSync(args.find((arg) => arg.startsWith("--props=")).slice(8)));
      assert.equal(props.stem, "music");
      writeFileSync(args[3], "Remotion PCM");
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 0));
      return child;
    };
    syncBuiltinESMExports();
    const { stems } = await import(${JSON.stringify(module.href)});
    await stems({ publish: true, video: process.argv[1] });
    assert.equal(readFileSync("out/publish/stems/music.wav", "utf8"), "Remotion PCM");
    await stems({});
    writeFileSync("out/publish/stems/stems.json", "external manifest");
    writeFileSync("out/publish/stems/master.wav", "external master");
    writeFileSync("out/publish/stems/music.wav", "published PCM");
    await stems({ video: process.argv[1] });
    assert.equal(readFileSync("out/publish/stems/music.wav", "utf8"), "published PCM");
    assert.equal(readFileSync("out/publish/stems/master.wav", "utf8"), "external master");
    assert.equal(readFileSync("out/publish/stems/stems.json", "utf8"), "external manifest");
    assert.equal(readFileSync("out/stems/v1.mp4/music.wav", "utf8"), "Remotion PCM");
    await stems({ aspect: "9:16" });
  `, file], { cwd: p.root });
  assert.equal(readFileSync(join(p.paths.out, "publish", "stems", "music.wav"), "utf8"), "published PCM");
  assert.deepEqual(JSON.parse(readFileSync(join(p.paths.out, "stems.9x16", "stems.json"), "utf8")), {
    videoSha256: createHash("sha256").update(readFileSync(portrait)).digest("hex"),
    tracks: [{ role: "music", file: "music.wav" }],
  });
  assert.equal(existsSync(deliveryStemsPath(file)), false);
  assert.equal(readFileSync(file, "utf8"), "legacy delivery");
});

function publishFixture(t) {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  cpSync(join(ROOT, "examples", "postman"), p.root, { recursive: true });
  const configPath = join(p.root, "onevideo.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  writeFileSync(configPath, JSON.stringify({ ...config, music: { enabled: false } }));
  execFileSync(process.execPath, [join(ROOT, ".github", "prepare-silent-voice.mjs"), p.root]);
  writeFileSync(join(p.root, "plan", "timeline.json"), JSON.stringify({ duration: 10, captions: { items: [] } }));
  const loaded = loadProject(p.root);
  const file = join(p.paths.out, "versions", "v1.mp4");
  writeFileSync(file, "main delivery");
  recordRender(loaded, { v: 1, file }, { alias: join(p.paths.out, "postman.mp4") });
  writeFileSync(loaded.paths.review, JSON.stringify({
    verdict: "pass", subject: { ...reviewSubject(loaded), version: "out/versions/v1.mp4" }, evidence: { timelineMatches: true },
  }));
  approveStage(loaded, pipelineDef(loaded.config.pipeline), "review");
  return p;
}

test("render keeps the clean cut canonical and adds a separate composite only on request", (t) => {
  const p = publishFixture(t);
  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  const rendersModule = new URL("../cli/lib/publish/renders.mjs", import.meta.url);
  const projectModule = new URL("../cli/lib/core/project.mjs", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import cp from "node:child_process";
    import { EventEmitter } from "node:events";
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { loadProject } from ${JSON.stringify(projectModule.href)};
    import { readRenders, resolveVideo } from ${JSON.stringify(rendersModule.href)};
    const spawn = cp.spawn;
    const calls = [];
    cp.spawn = (bin, args, options) => {
      if (!bin.endsWith("remotion") || args[0] !== "render") return spawn(bin, args, options);
      const { cleanMaster, qcBounds, ...timeline } = JSON.parse(readFileSync(args.find((arg) => arg.startsWith("--props=")).slice(8)));
      assert.equal(timeline.captions.enabled, true);
      assert.ok(timeline.watermark);
      assert.deepEqual(timeline, JSON.parse(readFileSync("plan/timeline.json")));
      assert.ok(args.includes("--frames=30-60"));
      calls.push(cleanMaster);
      writeFileSync(args[3], cleanMaster ? "clean" : "composite");
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 0));
      return child;
    };
    syncBuiltinESMExports();
    const { render } = await import(${JSON.stringify(module.href)});
    const options = { frames: "30-60", legacyAudio: true };
    const alias = await render(options);
    assert.deepEqual(calls, [true]);
    const project = loadProject();
    assert.equal(readRenders(project).at(-1).overlays, undefined);
    assert.equal(await render({ ...options, withOverlays: true }), alias);
    assert.deepEqual(calls, [true, true, false]);
    const entry = readRenders(project).at(-1);
    assert.equal(entry.overlays, "out/versions/v3-part.with-overlays.mp4");
    assert.equal(readFileSync(alias, "utf8"), "clean");
    assert.equal(readFileSync(entry.overlays, "utf8"), "composite");
    assert.equal(resolveVideo(project).entry.file, entry.file);
    assert.equal(resolveVideo(project, entry.overlays).offset, 1);
    const config = JSON.parse(readFileSync("onevideo.json"));
    writeFileSync("onevideo.json", JSON.stringify({ ...config, render: { withOverlays: true, keepVersions: 1 } }));
    await render(options);
    assert.deepEqual(calls, [true, true, false, true, false]);
    assert.equal(existsSync(entry.overlays), false);
    assert.equal(existsSync(entry.overlays + ".qc-bounds.json"), false);
  `], { cwd: p.root });
});

test("a clean alternate-aspect rerender removes the old overlay delivery and its sidecars", (t) => {
  const p = publishFixture(t);
  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  const clean = "out/postman.9x16.mp4";
  const composite = "out/postman.9x16.with-overlays.mp4";
  const stale = [composite, `${composite}.qc-bounds.json`, `${composite}.stems/stems.json`];
  mkdirSync(join(p.root, `${composite}.stems`));
  for (const path of stale) writeFileSync(join(p.root, path), "old delivery");
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import cp from "node:child_process";
    import { EventEmitter } from "node:events";
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const spawn = cp.spawn;
    let fail = true;
    cp.spawn = (bin, args, options) => {
      if (!bin.endsWith("remotion") || args[0] !== "render") return spawn(bin, args, options);
      if (!fail) writeFileSync(args[3], "new clean master");
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", fail ? 1 : 0));
      return child;
    };
    syncBuiltinESMExports();
    const { render } = await import(${JSON.stringify(module.href)});
    const options = { aspect: "9:16", legacyAudio: true };
    await assert.rejects(render(options), /exited 1/);
    for (const path of ${JSON.stringify(stale)}) assert.ok(existsSync(path), path);
    fail = false;
    await render(options);
    assert.equal(readFileSync(${JSON.stringify(clean)}, "utf8"), "new clean master");
    for (const path of ${JSON.stringify(stale)}) assert.ok(!existsSync(path), path);
  `], { cwd: p.root });
});

test("explicit alternate-aspect segments resolve the range from their own bound sidecar", (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  const file = join(p.paths.out, "demo.9x16.part.with-overlays.mp4");
  writeFileSync(file, "composited segment");
  const timeline = "123456789abc";
  const aspectCut = { aspect: "9:16", fps: 24, frames: [12, 29], part: true };
  writeQcBounds(file, { step: 12, samples: [], timeline, aspectCut });
  const result = resolveVideo(p, file);
  assert.equal(result.offset, 0.5);
  assert.deepEqual(result.entry, { file: "out/demo.9x16.part.with-overlays.mp4", aspect: "9:16",
    offset: 0.5, frames: [12, 29], part: true, timeline, usage: undefined });
  writeFileSync(file, "replacement bytes");
  assert.deepEqual(resolveVideo(p, file), { file, offset: 0, entry: null });
});

test("render --aspect retries a format whose previous render failed AAC peak verification", (t) => {
  const p = publishFixture(t);
  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import cp from "node:child_process";
    import { EventEmitter } from "node:events";
    import { existsSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const spawn = cp.spawn;
    let renders = 0;
    cp.spawn = (bin, args, options) => {
      if (!bin.endsWith("remotion")) return spawn(bin, args, options);
      const isRender = args[0] === "render";
      const mux = args[0] === "ffmpeg" && args.includes("+faststart");
      const measure = args[0] === "ffmpeg" && args.some((arg) => arg.includes("loudnorm="));
      if (!isRender && !mux && !measure) return spawn(bin, args, options);
      if (isRender) {
        renders++;
        writeFileSync(args[3], "unverified Remotion MP4");
      }
      if (mux) writeFileSync(args.at(-1), "AAC mux candidate");
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        if (measure) child.stderr.emit("data", Buffer.from("forced AAC measurement failure"));
        child.emit("close", measure ? 1 : 0);
      });
      return child;
    };
    syncBuiltinESMExports();
    const { render } = await import(${JSON.stringify(module.href)});
    const args = { aspect: "9:16" };
    const peakError = /cannot verify AAC delivery peak:.*forced AAC measurement failure/;
    await assert.rejects(render(args), peakError);
    await assert.rejects(render(args), peakError);
    assert.equal(renders, 2);
    assert.equal(existsSync("out/postman.9x16.mp4"), false);
  `], { cwd: p.root });
});

test("publish rejects unreviewed or missing alternate formats without rendering or partial writes", (t) => {
  const p = publishFixture(t);
  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import cp from "node:child_process";
    import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const first = "out/postman.9x16.mp4";
    const captions = "out/publish/captions.9x16.srt";
    mkdirSync("out/publish");
    writeFileSync(first, "old portrait");
    utimesSync(first, 0, 0);
    writeFileSync(captions, "old captions");
    let renders = 0;
    const spawn = cp.spawn;
    cp.spawn = (bin, args, options) => {
      if (bin.endsWith("remotion") && args[0] === "render") renders++;
      return spawn(bin, args, options);
    };
    syncBuiltinESMExports();
    const { publish } = await import(${JSON.stringify(module.href)});
    await assert.rejects(publish({ formats: "9:16,1:1" }), /9:16 variant cannot be published/);
    assert.equal(renders, 0);
    assert.equal(readFileSync(first, "utf8"), "old portrait");
    assert.equal(readFileSync(captions, "utf8"), "old captions");
    assert.equal(existsSync("plan/publish.json"), false);
  `], { cwd: p.root });
});

test("publish refuses personal projects and cuts marked personal by their render", (t) => {
  const p = publishFixture(t);
  const module = new URL("../cli/commands/render.mjs", import.meta.url);
  const boundsModule = new URL("../cli/lib/core/qc-bounds.mjs", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    import { publish } from ${JSON.stringify(module.href)};
    import { writeQcBounds } from ${JSON.stringify(boundsModule.href)};
    const config = readFileSync("onevideo.json", "utf8");
    const blocked = /personal-use cuts cannot be published/;
    writeFileSync("onevideo.json", JSON.stringify({ ...JSON.parse(config), usage: "personal" }));
    await assert.rejects(publish({}), blocked);
    await assert.rejects(publish({ webOnly: true }), blocked);
    writeFileSync("onevideo.json", config);
    const bounds = { step: 15, samples: [], usage: "personal" };
    const portrait = "out/postman.9x16.mp4";
    writeFileSync(portrait, "personal portrait");
    writeQcBounds(portrait, bounds);
    await assert.rejects(publish({}), blocked);
    writeQcBounds("out/postman.mp4", bounds);
    await assert.rejects(publish({}), blocked);
    assert.equal(existsSync("plan/publish.json"), false);
  `], { cwd: p.root });
});

test("adoptLegacy: an unversioned render becomes v1 instead of being overwritten", () => {
  const p = project();
  const alias = join(p.paths.out, "demo.mp4");
  writeFileSync(alias, "old cut");
  const old = adoptLegacy(p, alias);
  assert.equal(old.v, 1);
  assert.equal(old.legacy, true);
  assert.equal(readFileSync(join(p.root, old.file), "utf8"), "old cut");
  assert.ok(!existsSync(alias));
  const r2 = render(p);
  assert.equal(r2.v, 2);
  // Now the alias is a logged version's link: nothing to adopt.
  assert.equal(adoptLegacy(p, alias), null);
  assert.equal(adoptLegacy(p, join(p.paths.out, "missing.mp4")), null);
  assert.deepEqual(readRenders(p).map((r) => r.v), [1, 2]);
});

test("adoptLegacy: an alias the log already knows is not adopted again", () => {
  const p = project();
  const alias = join(p.paths.out, "demo.mp4");
  render(p);
  render(p);
  render(p); // v1 pruned
  // A copy (not a link) of a logged render, e.g. after rsync or a filesystem without hard links.
  writeFileSync(alias, "render 3");
  assert.equal(adoptLegacy(p, alias), null);
  assert.deepEqual(readRenders(p).map((r) => r.v), [1, 2, 3]);
});
