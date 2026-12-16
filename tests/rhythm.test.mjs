import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectiveMusicConfig, hasPendingStoryScore, loadMusicGrid, prepareCutMusic, prepareMusic } from "../cli/lib/audio/music.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { loadProject, writeJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { fetchMusic, loadMusicCatalog } from "../cli/lib/library/music.mjs";
import { prepareDirectedMusic, prepareRenderBeats } from "../cli/lib/soundtrack/index.mjs";
import { compileTimeline, directedSfxConfig, prepareSfx } from "../cli/lib/timeline/index.mjs";
import { collectAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";

const title = (id, extra) => ({ id, type: "title", enter: "cut", props: { title: id }, ...extra });

test("a story score prepared after snapping is selected on recompile", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-rhythm-story-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { fps: 30, beats: { scenes: true }, music: {
    preset: "story", arc: [{ at: "intro", mood: "intro" }, { at: "turn", mood: "turn" }],
  } };
  writeJson(join(root, "onevideo.json"), config);
  const storyboard = { scenes: [title("intro", { hold: 0.3 }), title("turn")] };
  const script = { scenes: [{ id: "intro", narration: "First phrase." }, { id: "turn" }] };
  const timings = { scenes: { intro: { file: "audio/intro.wav", duration: 1.16, lines: [{ text: "First phrase.", start: 0, end: 1.16 }] } } };
  const project = loadProject(root);
  const compile = (config) => compileTimeline({ root, config, script, storyboard, timings }).timeline;
  const unsnapped = compile({ ...config, beats: { snap: false } });
  assert.equal(unsnapped.scenes[1].from, 44);
  await prepareMusic(project, {}, { timeline: unsnapped, plan: { script } });
  const snapped = compile(config);
  assert.equal(snapped.scenes[1].from, 45);
  assert.equal(prepareCutMusic(root, config.music, snapped, script), true);
  const ready = compile(config);
  assert.match(ready.music.src, /^music\/story-[a-f\d]+\.wav$/u);
  assert.equal(hasPendingStoryScore(ready), false);
});

test("fixed-offset story music repeats its audible beats to snap late fragment endings", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-rhythm-story-loop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { fps: 30, beats: { fragments: "beat", scenes: false }, music: { preset: "story", offset: 1.5 },
    sfx: { transition: null } };
  writeJson(join(root, "onevideo.json"), config);
  const script = { scenes: [{ id: "intro" }, { id: "turn" }] };
  const storyboard = { scenes: [title("intro", { duration: 2 }), title("turn", { duration: 5 })] };
  const fragments = [{ id: "first", sceneIds: ["intro"] }, { id: "last", sceneIds: ["turn"] }];
  await prepareMusic(loadProject(root), { duration: 4 }, { plan: { script } });
  const { timeline, errors } = compileTimeline({ root, config, script, storyboard, fragments });
  assert.deepEqual(errors, []);
  assert.equal(timeline.scenes[1].from, 68);
  assert.equal(timeline.totalFrames, 218);
  assert.ok(timeline.beats.includes(2.5), "the source restarts at its fixed offset after 2.5 seconds");
});

test("automatic music observes project usage even for previously prepared tracks", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-music-usage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = join(root, "music-cache");
  t.after(() => {
    if (cache === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = cache;
  });
  const bundled = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  await fetchMusic(bundled);
  const { bundled_file, ...cached } = bundled;
  const personalOnly = { ...cached, id: "cached-personal", license: "CC-BY-NC-4.0", commercial_ok: false };
  const catalog = { version: 1, entries: [personalOnly, bundled] };
  const config = { soundDirection: true, music: { mood: "hopeful" } };
  writeJson(join(root, "onevideo.json"), config);
  const project = loadProject(root);
  assert.equal((await prepareDirectedMusic(project, { catalog })).track, bundled.id);

  const personal = { ...project, config: { ...config, usage: "personal" } };
  assert.equal((await prepareDirectedMusic(personal, { catalog })).track, personalOnly.id);
  assert.notEqual(effectiveMusicConfig(root, config).track, personalOnly.id);
  assert.equal((await prepareDirectedMusic(project, { catalog })).track, bundled.id);
});

test("fragment music selects one verified bed by measured duration and energy, and invalidates stale pins", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-fragment-music-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = join(root, "music-cache");
  t.after(() => {
    if (cache === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = cache;
  });
  const bundled = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  const { bundled_file, ...source } = bundled;
  const remote = { ...source, id: "remote-bright", mood: ["bright"], energy: 5,
    download_url: "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Test.mp3" };
  const catalog = { version: 1, entries: [{ ...bundled, mood: ["calm"], energy: 1 }, remote] };
  const config = { soundDirection: true, music: { mood: "calm" } };
  writeJson(join(root, "onevideo.json"), config);
  const project = loadProject(root);
  writeJson(project.paths.storyboard, { scenes: [
    title("first", { duration: 3, music: { mood: "calm", energy: 1 } }),
    title("second", { duration: 2, music: { mood: "bright", energy: 5 } }),
  ] });
  writeJson(project.paths.timings, { scenes: { second: { duration: 9 } } });
  let requests = 0;
  const fetchBytes = async (url) => {
    requests++;
    assert.equal(url, remote.download_url);
    return readFileSync(new URL(`../library/music/bundled/${bundled_file}`, import.meta.url));
  };
  const options = { catalog, fetchBytes, context: { mode: "release", spendPolicy: "free-only" } };
  assert.equal((await prepareDirectedMusic(project, options)).track, bundled.id);
  assert.equal(requests, 0);
  const remoteConfig = { ...config, music: { ...config.music, allowRemote: true } };
  const remoteProject = { ...project, config: remoteConfig };
  // Use isolated caches so the remote fixture, which reuses the bundled bytes, must actually fetch.
  process.env.ONEVIDEO_MUSIC_CACHE = join(root, "remote-cache");
  assert.equal((await prepareDirectedMusic(remoteProject, options)).track, remote.id);
  assert.equal((await prepareDirectedMusic(remoteProject, options)).track, remote.id);
  assert.equal(requests, 1);
  assert.equal(effectiveMusicConfig(root, remoteConfig).track, remote.id);
  writeJson(project.paths.timings, { scenes: { first: { duration: 12 } } });
  assert.equal(effectiveMusicConfig(root, remoteConfig).track, undefined);
  assert.equal((await prepareDirectedMusic(remoteProject, options)).track, bundled.id);
  const explicit = { ...project, config: { ...remoteConfig, music: { track: remote.id } } };
  assert.equal((await prepareDirectedMusic(explicit, options)).track, remote.id);
});

test("a fixed offset disqualifies catalog tracks ending at the rounded playback frame", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-music-offset-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = join(root, "music-cache");
  t.after(() => {
    if (cache === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = cache;
  });
  const config = { soundDirection: true, music: { mood: "calm", offset: 1.99, allowRemote: true } };
  writeJson(join(root, "onevideo.json"), config);
  const project = loadProject(root);
  const downloads = new Map();
  const catalog = { entries: [2, 4].map((duration, i) => {
    const id = i ? "b-long" : "a-short";
    const file = join(root, `${id}.wav`);
    const samples = Int16Array.from({ length: 8000 * duration }, (_, n) => Math.round(Math.sin(n * Math.PI * 0.11) * 8000));
    writeWav(file, { samples, sampleRate: 8000, channels: 1 });
    const bytes = readFileSync(file);
    const download_url = `https://incompetech.com/music/royalty-free/mp3-royaltyfree/${id}.wav`;
    downloads.set(download_url, bytes);
    return { id, mood: ["calm"], commercial_ok: true, download_url,
      sha256: createHash("sha256").update(bytes).digest("hex"), audio: { duration } };
  }) };
  const options = { catalog, fetchBytes: async (url) => downloads.get(url) };
  assert.equal((await prepareDirectedMusic(project, options)).track, "b-long");
  writeJson(project.p("plan", "music-selection.json"), {
    authored: JSON.stringify(config.music), personal: false, music: { ...config.music, track: "a-short" },
  });
  assert.equal((await prepareDirectedMusic(project, options)).track, "b-long");
});

test("manual phase snaps compatible cuts and their shared accents without shortening narration", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-rhythm-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    name: "rhythm", title: "Rhythm", pipeline: "data-explainer", style: "midnight-data", aspect: "16:9",
    fps: 30, soundDirection: true, beats: { bpm: 120, phase: 0.2 },
  };
  writeJson(join(root, "onevideo.json"), config);
  const project = loadProject(root);
  const script = { scenes: [{ id: "intro", narration: "First phrase." }, { id: "detail", narration: "Second phrase." }, { id: "outro" }] };
  const storyboard = { scenes: [
    title("intro", { hold: 0.54 }),
    title("detail", { hold: 0.5, overlays: [{ type: "flash", at: 0.57, snap: true }], shots: [{ at: 0 }, { at: 1.07, cut: true }] }),
    title("outro", { duration: 2, snap: false }),
  ] };
  const timings = { scenes: {
    intro: { file: "audio/intro.wav", duration: 1.76, lines: [{ text: "First phrase.", start: 0, end: 1.76 }] },
    detail: { file: "audio/detail.wav", duration: 1.3, lines: [{ text: "Second phrase.", start: 0.2, end: 1.3 }] },
  } };
  for (const { file, duration } of Object.values(timings.scenes)) {
    writeWav(project.p("public", file), { sampleRate: 24000, channels: 1, samples: new Int16Array(duration * 24000) });
  }
  writeWav(project.p("public", "music/bgm.wav"), { sampleRate: 24000, channels: 1, samples: new Int16Array(7 * 24000) });
  const compile = (board = storyboard) => compileTimeline({ root, config, script, storyboard: board, timings });
  const pre = compile();
  prepareSfx(project, {}, { plan: { storyboard }, timeline: pre.timeline });
  const { timeline, errors } = compile();
  assert.deepEqual(errors, []);
  assert.deepEqual(validateNamed("project", config), []);
  assert.deepEqual(validateNamed("storyboard", storyboard), []);
  assert.deepEqual(timeline.scenes.map(({ from }) => from), [0, 66, 123]);
  assert.equal(timeline.totalFrames, 183);
  assert.equal(timeline.scenes[1].overlays[0].t, 0.5);
  assert.equal(timeline.scenes[1].shots[1].t, 1);
  assert.deepEqual(timeline.accents.map(({ frame, kind }) => [frame, kind]), [[66, "cut"], [81, "reveal"], [96, "cut"]]);
  assert.deepEqual(timeline.sfx.map(({ sound, at }) => [sound, at]), [["whoosh-soft", 2.2], ["impact", 2.7], ["whoosh-soft", 3.2]]);
  const manifest = await collectAudioManifest(project, timeline);
  assert.deepEqual(manifest.beatGrid.downbeatSamples, [9600, 105600, 201600]);
  assert.deepEqual(manifest.tracks.find(({ role }) => role === "sfx").placements.map(({ startSample }) => startSample), [105600, 129600, 153600]);
  const late = [storyboard.scenes[0], { ...storyboard.scenes[1], hold: 0.65 }];
  assert.equal(compile({ scenes: [...late, storyboard.scenes[2]] }).timeline.scenes[2].from, 128);
  assert.equal(compile({ scenes: [...late, { ...storyboard.scenes[2], snap: true }] }).timeline.scenes[2].from, 126);
  assert.equal(compile({ scenes: [title("intro", { duration: 2.3 }), ...storyboard.scenes.slice(1)] }).timeline.scenes[1].from, 69);
});

test("sound direction prepares a mood-matched bundled track or a procedural bed and defaults to the SFX palette", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-auto-sound-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = join(root, "music-cache");
  t.after(() => {
    if (cache === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = cache;
  });
  const config = { soundDirection: true, music: { mood: "uplifting" } };
  writeJson(join(root, "onevideo.json"), config);
  const project = loadProject(root);
  await prepareRenderBeats(project, { log() {} });
  const music = effectiveMusicConfig(root, config);
  assert.equal(music.track, "incompetech-stoic-morning");
  assert.ok(loadMusicGrid(root, music).beats.length);
  assert.deepEqual(directedSfxConfig(config), { transition: "auto", overlays: "auto", motion: "auto" });
  assert.deepEqual(directedSfxConfig({ ...config, sfx: { transition: null } }), { transition: null });
  const missing = { ...project, config: { name: "rhythm", title: "Rhythm", pipeline: "data-explainer", ...config, music: { mood: "no-such-mood", preset: "bright" } } };
  await prepareRenderBeats(missing, { log() {} });
  assert.ok(existsSync(missing.p("public/music/bgm.wav")));
  assert.equal(loadMusicGrid(root, effectiveMusicConfig(root, missing.config)).source, "synth:bright");
});
