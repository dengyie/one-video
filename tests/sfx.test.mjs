import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { loadProject, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { previewOutdated, productsHash } from "../cli/lib/core/state.mjs";
import { previewEvidence, previewInputs } from "../cli/lib/core/preview-inputs.mjs";
import { prepareCutTimeline } from "../cli/commands/render.mjs";
import { loadCatalog } from "../cli/lib/library/catalog.mjs";
import { createSfxCuePlan, resolveSfxSettings } from "../cli/lib/timeline/sfx.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { estimatedTimings, example, ROOT } from "./helpers.mjs";

test("automatic repetition limits leave authored cues alone", () => {
  const scenes = Array.from({ length: 8 }, (_, i) => ({
    id: `photo-${i}`, start: i * 2, type: "media", props: { collage: true },
  }));
  const plan = createSfxCuePlan({ motion: "auto" }, 30, { automaticLimit: 4 });
  const errors = [];
  plan.scene({ id: "photo-0", sfx: [{ sound: "whoosh-soft", at: 0.6 }] }, [], 2, 0, errors);
  const result = plan.resolve(scenes, { errors, catalog: { entries: [] } });
  assert.deepEqual(errors, []);
  assert.deepEqual(result.map(({ sound, at }) => [sound, at]), [0, 0.6, 2, 4, 6].map((at) => ["whoosh-soft", at]));
});

test("collage preserves the directed palette and beat accents while limiting motion variants", () => {
  const { sfx, automaticLimit } = resolveSfxSettings({ style: "playful-collage", soundDirection: true });
  assert.deepEqual(sfx, { transition: "auto", overlays: "auto", motion: "auto" });
  const scenes = Array.from({ length: 8 }, (_, i) => ({
    id: `photo-${i}`, start: i * 2, type: "media", props: { collage: true },
  }));
  const accents = scenes.map(({ id, start }) => ({ sceneId: id, frame: (start + 1) * 30, kind: "cut" }));
  const errors = [];
  const plan = createSfxCuePlan(sfx, 30, { automaticLimit });
  plan.scene({ id: "photo-0", sfx: [{ sound: "whoosh-soft", at: 0.6 }] }, [], 2, 0, errors);
  const cues = plan.resolve(scenes, { errors, accents, catalog: { entries: [] } });
  assert.deepEqual(errors, []);
  assert.deepEqual(cues.filter(({ motion }) => motion).map(({ at, sound }) => [at, sound]),
    [0, 2, 4, 6].map((at) => [at, "whoosh-soft"]));
  assert.deepEqual(cues.filter(({ motion }) => !motion).map(({ at, sound }) => [at, sound]),
    [0.6, ...accents.map(({ frame }) => frame / 30)].map((at) => [at, "whoosh-soft"]));
});

function projectWithTimings(t) {
  const ex = example({ media: [] });
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const path = (...parts) => join(ex.root, ...parts);
  const run = (...args) => execFileSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], { cwd: ex.root, encoding: "utf8" });
  const config = { ...ex.config, music: { enabled: false }, sfx: {}, tts: { provider: "fish-s3", unit: "scene" } };
  for (const sb of ex.storyboard.scenes) delete sb.sfx;
  const save = () => {
    writeJson(path("onevideo.json"), config);
    writeJson(path("plan", "script.json"), ex.script);
    writeJson(path("plan", "storyboard.json"), ex.storyboard);
    writeJson(path("plan", "assets.json"), ex.fetchedAssets);
  };
  const time = async () => writeJson(path("plan", "timings.json"), await estimatedTimings(ex.script, config));
  return { ...ex, path, run, config, save, time };
}

test("playful collage warms its automatic motion sounds before narration", async (t) => {
  for (const motion of [undefined, "none"]) {
    const { root, config, script, storyboard, fetchedAssets: assets, save, run } = projectWithTimings(t);
    config.style = "playful-collage";
    if (motion) config.sfx.motion = motion;
    storyboard.scenes[0] = { id: storyboard.scenes[0].id, type: "media", props: { asset: assets.items[0].id } };
    save();
    run("sfx");
    const timings = await estimatedTimings(script, config);
    const { errors, timeline } = compileTimeline({ config, script, storyboard, timings, assets, root });
    assert.deepEqual(errors.filter((error) => error.startsWith('sfx "')), []);
    assert.equal(timeline.sfx.some((cue) => cue.motion === "push"), motion !== "none");
  }
});

test("sfx prepares the resolved cues and records their placements without preparing music", (t) => {
  const ex = example({ media: [] });
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const path = (...parts) => join(ex.root, ...parts);
  const run = (...args) => execFileSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], { cwd: ex.root, encoding: "utf8" });
  const config = { ...ex.config, sfx: { transition: "synth:whoosh", volume: 0.5 } };
  for (const sb of ex.storyboard.scenes) delete sb.sfx;
  ex.storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }, { sound: "shutter-09", at: 0.5 }];
  writeJson(path("onevideo.json"), config);
  writeJson(path("plan", "script.json"), ex.script);
  writeJson(path("plan", "storyboard.json"), ex.storyboard);
  writeJson(path("plan", "assets.json"), ex.fetchedAssets);

  run("sfx");
  const fx = path("public", "sfx", "synth-tick.wav");
  const manifestFile = path("plan", "audio", "main.json");
  assert.ok(existsSync(fx));
  assert.ok(!existsSync(manifestFile));
  writeJson(path("plan", "timings.json"), ex.timings);
  run("sfx", "synth:pop");
  assert.ok(existsSync(path("public", "sfx", "synth-pop.wav")));
  assert.ok(!existsSync(path("public", "music")));
  assert.ok(!existsSync(path("plan", "timeline.json")));

  const stage = readFileSync(manifestFile, "utf8");
  const manifest = JSON.parse(stage);
  const sfx = manifest.tracks.find((track) => track.role === "sfx");
  assert.equal(sfx.assets.find((asset) => asset.path === "public/sfx/synth-tick.wav").sha256,
    createHash("sha256").update(readFileSync(fx)).digest("hex"));
  assert.ok(!sfx.assets.some((asset) => asset.path.endsWith("synth-pop.wav")));
  const curated = loadCatalog().entries.find(({ id }) => id === "shutter-09");
  const generated = sfx.assets.find((asset) => asset.path === "public/sfx/shutter-09.wav");
  assert.equal(curated.provenance.source, "onevideo:audioldm");
  assert.equal(generated.provenance.catalogId, curated.id);
  assert.equal(generated.sha256, curated.sha256);
  assert.equal(generated.license, curated.provenance.license);
  assert.deepEqual(readJson(path("plan", "sfx-lock.json")).sounds[curated.id], {
    kind: "catalog", id: curated.id, sha256: curated.sha256,
  });
  run("timeline", "--force");
  assert.equal(readFileSync(manifestFile, "utf8"), stage);
  const timeline = readJson(path("plan", "timeline.json"));
  assert.equal(timeline.music, null);
  assert.equal(sfx.placements.length, timeline.sfx.length);
  assert.ok(sfx.placements.length > 1);
  for (const [i, cue] of timeline.sfx.entries()) {
    const at = Math.round(cue.at * timeline.fps);
    assert.equal(sfx.placements[i].startSample, Math.round(at * 48000 / timeline.fps));
    assert.equal(sfx.placements[i].endSample,
      Math.round(Math.min(timeline.totalFrames, at + Math.round(cue.duration * timeline.fps) + 2) * 48000 / timeline.fps));
  }

  writeJson(path("onevideo.json"), { ...config, music: { enabled: false } });
  assert.match(run("music", "--sfx", "synth:riser"), /music disabled/);
  assert.ok(existsSync(path("public", "sfx", "synth-riser.wav")));
});

test("edited narration warms unresolved SFX without overwriting the last manifest", async (t) => {
  const { path, run, script, storyboard, save, time } = projectWithTimings(t);
  save();
  await time();
  run("sfx");
  const manifest = path("plan", "audio", "main.json");
  const original = readFileSync(manifest, "utf8");
  const phrase = "新旁白提示";
  script.scenes[0].narration += phrase + "。";
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: phrase }];
  save();
  run("sfx");
  assert.ok(existsSync(path("public", "sfx", "synth-tick.wav")), "asset for the unresolved phrase was not prepared");
  assert.equal(readFileSync(manifest, "utf8"), original);
  await time();
  const timeline = run("timeline", "--force");
  assert.doesNotMatch(timeline, /sfx "synth:tick" missing/);
  assert.equal(readJson(manifest).tracks.find((track) => track.role === "sfx").placements.length, 1);
});

test("prepared cues lock id and hash, restore copies, and reject a missing locked external file", async (t) => {
  const { path, run, root, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "click", at: 0 }];
  save();
  await time();
  const lockPath = path("plan", "sfx-lock.json");
  const wav = path("public", "sfx", "click.wav");
  run("sfx");
  const lock = readJson(lockPath);
  const [repo, ext] = ["click-01", "click-05"].map((id) => loadCatalog().entries.find((e) => e.id === id));
  assert.equal(ext.store, "ext");
  assert.deepEqual(lock.sounds.click, { kind: "catalog", id: repo.id, sha256: repo.sha256 });
  assert.equal(createHash("sha256").update(readFileSync(wav)).digest("hex"), repo.sha256);
  writeFileSync(wav, "stale cached copy");
  run("sfx");
  assert.equal(createHash("sha256").update(readFileSync(wav)).digest("hex"), repo.sha256);
  assert.deepEqual(readJson(lockPath), lock);
  lock.sounds.click = { kind: "catalog", id: repo.id, sha256: "0".repeat(64) };
  writeJson(lockPath, lock);
  const invoke = (...args) => spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], {
    cwd: root, encoding: "utf8", env: { ...process.env, ONEVIDEO_LIBRARY_EXT: path("missing-external-store") },
  });
  const drift = invoke("sfx", "--force");
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /no longer matches click-01 in plan\/sfx-lock\.json/);
  lock.sounds.click = { kind: "catalog", id: ext.id, sha256: ext.sha256 };
  writeJson(lockPath, lock);
  const missing = invoke("sfx", "--force");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /click-05.*external file.*missing/);
  const missingExact = invoke("sfx", ext.id, "--force");
  assert.equal(missingExact.status, 1);
  assert.match(missingExact.stderr, /click-05.*external file.*missing/);
  const externalFile = path("missing-external-store", ext.file);
  mkdirSync(dirname(externalFile), { recursive: true });
  writeFileSync(externalFile, readFileSync(wav));
  const corrupt = invoke("sfx", "--force");
  assert.equal(corrupt.status, 1);
  assert.match(corrupt.stderr, /no longer matches click-05 in plan\/sfx-lock\.json/);
  const corruptExact = invoke("sfx", ext.id, "--force");
  assert.equal(corruptExact.status, 1);
  assert.match(corruptExact.stderr, /click-05.*does not match its catalog hash/);
  assert.deepEqual(readJson(lockPath), lock);
  assert.equal(createHash("sha256").update(readFileSync(wav)).digest("hex"), repo.sha256);
});

test("BGM and SFX reruns replace only their own sounds without moving narration, captions or picture", async (t) => {
  const { config, path, run, storyboard, save, time } = projectWithTimings(t);
  config.music = { preset: "ambient", offset: 0 };
  storyboard.scenes[0].sfx = [{ sound: "click", at: 0.25 }];
  save();
  await time();
  const timingsFile = path("plan", "timings.json");
  const timings = readFileSync(timingsFile);
  const voiceFiles = Object.values(JSON.parse(timings).scenes).filter(({ file }) => file).map(({ file, duration }) => {
    const wav = path("public", file);
    mkdirSync(dirname(wav), { recursive: true });
    writeWav(wav, {
      sampleRate: 24000, channels: 1,
      samples: Int16Array.from({ length: Math.ceil(24000 * duration) }, (_, i) => Math.round(1000 * Math.sin(i / 10))),
    });
    return wav;
  });
  run("sfx");
  run("bgm");
  const lock = path("plan", "sfx-lock.json");
  const sfx = path("public", "sfx", "click.wav");
  const bed = path("public", "music", "bgm.wav");
  const beatMap = `${bed}.beats.json`;
  const sfxBefore = [lock, sfx].map((file) => readFileSync(file));
  const voiceBefore = voiceFiles.map((file) => readFileSync(file));
  const track = (role) => readJson(path("plan", "audio", "main.json")).tracks.find((item) => item.role === role);
  const cut = () => {
    run("timeline");
    const { scenes, captions, narration, totalFrames } = readJson(path("plan", "timeline.json"));
    return { scenes, narration, totalFrames, srt: toSrt(captions.items), vtt: toVtt(captions.items) };
  };
  const baseline = cut();
  const narration = track("voice");
  assert.ok(narration.assets.every(({ sha256 }) => /^[a-f0-9]{64}$/.test(sha256)));
  const initialBed = readFileSync(bed);
  config.music.preset = "pulse";
  save();
  run("bgm", "--force");
  assert.deepEqual([lock, sfx].map((file) => readFileSync(file)), sfxBefore);
  assert.notDeepEqual(readFileSync(bed), initialBed);
  assert.deepEqual(cut(), baseline);
  const music = track("music");
  const musicBytes = [bed, beatMap].map((file) => readFileSync(file));

  storyboard.scenes[0].sfx[0].sound = "synth:tick";
  save();
  run("sfx", "--force");
  assert.equal(readJson(lock).sounds["synth:tick"].kind, "synth");
  assert.ok(track("sfx").placements.some(({ requestedSound }) => requestedSound === "synth:tick"));
  assert.deepEqual([bed, beatMap].map((file) => readFileSync(file)), musicBytes);
  assert.deepEqual(track("music"), music);
  assert.deepEqual(cut(), baseline);
  assert.deepEqual(track("voice"), narration);
  assert.deepEqual(readFileSync(timingsFile), timings);
  assert.deepEqual(voiceFiles.map((file) => readFileSync(file)), voiceBefore);
});

test("catalog updates leave matching pinned project WAVs in place even with --force", async (t) => {
  const { path, run, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "click", at: 0 }];
  save();
  await time();
  run("sfx");
  const lockFile = path("plan", "sfx-lock.json");
  const wav = path("public", "sfx", "click.wav");
  const oldBytes = readFileSync(join(ROOT, "library", "sfx", "click", "click-03.wav"));
  const lock = readJson(lockFile);
  assert.equal(lock.sounds.click.id, "click-01");
  const oldHash = createHash("sha256").update(oldBytes).digest("hex");
  assert.notEqual(oldHash, lock.sounds.click.sha256);
  lock.sounds.click.sha256 = oldHash;
  lock.categoryCopies.click = oldHash;
  writeJson(lockFile, lock);
  writeFileSync(wav, oldBytes);
  run("sfx", "--force");
  assert.deepEqual(readFileSync(wav), oldBytes);
  assert.deepEqual(readJson(lockFile), lock);
});

test("unlocked local WAVs with catalog and procedural names are not overwritten", async (t) => {
  const { path, run, storyboard, save, time } = projectWithTimings(t);
  const names = ["click", "click-05", "synth:tick"];
  storyboard.scenes[0].sfx = names.map((sound) => ({ sound, at: 0 }));
  save();
  await time();
  mkdirSync(path("public", "sfx"), { recursive: true });
  const catalog = loadCatalog();
  const custom = catalog.entries.find((e) => e.id === "ding-01");
  const bytes = readFileSync(join(ROOT, "library", custom.file));
  const files = names.map((name) => path("public", "sfx", `${name.replace(":", "-")}.wav`));
  for (const file of files) writeFileSync(file, bytes);
  run("sfx");
  const { sounds } = readJson(path("plan", "sfx-lock.json"));
  assert.deepEqual(sounds, Object.fromEntries(names.map((id) => [id, { kind: "local", id, sha256: custom.sha256 }])));
  for (const file of files) assert.deepEqual(readFileSync(file), bytes);
});

test("clearing a category lock reselects the available default rather than locking its cached fallback", async (t) => {
  const { path, run, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "click", at: 0 }];
  save();
  await time();
  const catalog = loadCatalog();
  const pin = (id) => ({ kind: "catalog", id, sha256: catalog.entries.find((e) => e.id === id).sha256 });
  const fallback = pin("click-02");
  const lockFile = path("plan", "sfx-lock.json");
  const wav = path("public", "sfx", "click.wav");
  const cachedHash = () => createHash("sha256").update(readFileSync(wav)).digest("hex");
  writeJson(lockFile, { version: 1, sounds: { click: fallback }, motion: {} });
  run("sfx");
  assert.equal(cachedHash(), fallback.sha256);
  const cleared = readJson(lockFile);
  delete cleared.sounds.click;
  writeJson(lockFile, cleared);
  run("sfx");
  const expected = pin(catalog.defaults.click);
  assert.equal(cachedHash(), expected.sha256);
  assert.deepEqual(readJson(lockFile).sounds.click, expected);
});

test("a manually installed catalog variant survives warming and the first category lock", async (t) => {
  const { path, run, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "click", at: 0 }];
  save();
  const variant = loadCatalog().entries.find((e) => e.id === "click-02");
  const bytes = readFileSync(join(ROOT, "library", variant.file));
  const wav = path("public", "sfx", "click.wav");
  const lockFile = path("plan", "sfx-lock.json");
  mkdirSync(path("public", "sfx"), { recursive: true });
  writeFileSync(wav, bytes);
  run("sfx");
  assert.deepEqual(readFileSync(wav), bytes);
  assert.ok(!existsSync(lockFile));
  await time();
  run("sfx");
  assert.deepEqual(readFileSync(wav), bytes);
  assert.deepEqual(readJson(lockFile).sounds.click, { kind: "catalog", id: variant.id, sha256: variant.sha256 });
});

test("preparing a cut before preview leaves its timeline unchanged at full render", async (t) => {
  const { path, root, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "click", at: 0 }];
  save();
  await time();
  const project = loadProject(root);
  const preview = prepareCutTimeline(project, { force: true });
  assert.equal(preview.sfx[0].resolvedSound, "click-01");
  assert.ok(existsSync(path("plan", "sfx-lock.json")));
  mkdirSync(path("public", "audio"), { recursive: true });
  for (const scene of preview.scenes) if (scene.audio) writeFileSync(path("public", scene.audio), "");
  writeFileSync(path("plan", "fixture.jpg"), "preview");
  const manifest = { timeline: productsHash(root, ["plan/timeline.json"]), sheets: ["plan/fixture.jpg"], scenes: [{ stills: ["plan/fixture.jpg"] }] };
  writeJson(path("plan", "preview.json"), { ...manifest, inputs: previewInputs(root, preview), evidence: previewEvidence(root, manifest) });
  assert.deepEqual(prepareCutTimeline(project, { force: true }), preview);
  assert.equal(previewOutdated(project), null);
});

test("auto motion keeps the locked rotation on a host without any catalog variants", (t) => {
  const { path, root } = projectWithTimings(t);
  writeJson(path("plan", "sfx-lock.json"), {
    version: 1, motion: { tick: ["tick-05", "tick-01"] },
    sounds: { "tick-05": { kind: "catalog", id: "tick-05", sha256: "a".repeat(64) } },
  });
  const scene = { type: "match-cut", start: 0, props: { items: [{ t: 0 }, { t: 1 }, { t: 2 }, { t: 3 }] } };
  const cues = createSfxCuePlan({ motion: "auto" }, 30).resolve([scene], { root, errors: [], catalog: { entries: [] } });
  assert.deepEqual(cues.map((c) => c.sound), ["tick-05", "tick-01", "tick-05"]);
  assert.equal(cues[0].resolvedSound, "tick-05");
});

test("first alternate-aspect SFX prepares a manifest from reusable main narration", async (t) => {
  const { path, run, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  save();
  await time();
  const main = readFileSync(path("plan", "timings.json"), "utf8");
  run("sfx", "--aspect", "9:16");
  const variant = readJson(path("plan", "timings.9x16.json"));
  assert.equal(variant.derivedFrom, "plan/timings.json");
  assert.equal(variant.scenes.hook.file, JSON.parse(main).scenes.hook.file);
  assert.equal(readFileSync(path("plan", "timings.json"), "utf8"), main);
  const manifest = readJson(path("plan", "audio", "main-9x16.json"));
  assert.equal(manifest.cutId, "main-9x16");
  assert.equal(manifest.tracks.find((track) => track.role === "sfx").placements.length, 1);
  assert.ok(!existsSync(path("plan", "audio", "main.json")));
});

test("alternate-aspect SFX can warm assets without synthesizing when timings cannot be reused", async (t) => {
  const { path, run, script, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  save();
  await time();
  script.scenes[0].narration += "新旁白。";
  save();
  run("sfx", "--aspect", "9:16");
  assert.ok(existsSync(path("public", "sfx", "synth-tick.wav")));
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});

test("first alternate-aspect SFX warms assets when the voice reference is missing", async (t) => {
  const { root, path, config, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  await time();
  config.tts = { provider: "qwen3-tts-local", ref: "missing.wav", refText: "Reference transcript." };
  save();
  const { status, stderr } = spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "sfx", "--aspect", "9:16"], { cwd: root, encoding: "utf8" });
  assert.equal(status, 0, stderr);
  assert.match(stderr, /⚠ .*tts\.ref: no file missing\.wav/);
  assert.ok(existsSync(path("public", "sfx", "synth-tick.wav")));
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});
