import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileTimeline, phraseTime, resolveAt, mergeTheme, researchSources, sourceList, credit, CUE_LEAD, boundaryTransition, transitionSfx } from "../cli/lib/timeline/index.mjs";
import { example, ROOT } from "./helpers.mjs";
import { compileCaptions } from "../cli/lib/captions/compile.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { mutedBackdrop, placeCaptions } from "../cli/lib/captions/layout.mjs";
import { captionPresentationAt } from "../shared/caption-timing.mjs";
import { linePointTimes, lineProgress, lineSegmentStart } from "../shared/line-reveal.mjs";
import { prepareCutMusic, loadMusicGrid, compileMusic } from "../cli/lib/audio/music.mjs";
import { beatsFile, gridBeats } from "../cli/lib/audio/beats.mjs";
import { readWav } from "../cli/lib/audio/wav.mjs";
import { collectAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { lumaAt, scrimFor, wordBackgroundLuminance, wordBox } from "../cli/lib/vision/subject.mjs";
import { srgbDecode } from "../shared/colorspace.mjs";
import { mediaDimGradient, mediaDimTransmission } from "../shared/mediadim.mjs";

test("portrait focus retains the authoring frame for native projects and aspect variants", () => {
  const props = { asset: "photo", regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.3 }] };
  const cut = (aspect, authoredConfig) => compileTimeline({
    config: { aspect }, authoredConfig,
    script: { scenes: [{ id: "f" }] },
    storyboard: { scenes: [{ id: "f", type: "focus", props, duration: 4 }] },
    assets: { items: [{ id: "photo", kind: "image", file: "photo.jpg" }] },
  }).timeline.scenes[0].props;
  assert.equal(cut("9:16").regionAspect, 9 / 16);
  assert.equal(cut("9:16", { aspect: "16:9" }).regionAspect, 16 / 9);
  assert.deepEqual(cut("16:9"), props);
});

test("a re-timed cut gets its own story arrangement long enough to play without looping", () => {
  const { root } = example({ media: ["music/bgm.wav"] });
  const base = join(root, "public", "music", "bgm.wav");
  writeFileSync(base, "original score");
  writeFileSync(beatsFile(base), JSON.stringify({
    source: "synth:story", scored: true, cut: { open: 0, finish: 3 },
    sections: [{ mood: "intro", start: 0, end: 3 }, { mood: "resolve", start: 3, end: 5 }],
  }));
  const config = { preset: "story", arc: [{ at: "open", mood: "intro" }, { at: "finish", mood: "resolve" }] };
  const script = { scenes: [{ id: "open" }, { id: "finish" }] };
  const grid = loadMusicGrid(root, config);
  const compile = (duration, start, warnings = []) => {
    const scenes = [{ id: "open", start: 0 }, { id: "finish", start }];
    return { music: compileMusic(config, { root, offset: 0, grid, scenes, script, duration, warnings }), scenes, duration };
  };
  const original = compile(4, 3);
  const longer = compile(7, 6);
  assert.equal(prepareCutMusic(root, config, original, script), false);
  assert.equal(longer.music.src, "music/bgm.wav");
  assert.equal(prepareCutMusic(root, config, longer, script), true);
  const warnings = [];
  const updated = compile(7, 6, warnings);
  assert.match(updated.music.src, /^music\/story-[a-f0-9]+\.wav$/);
  assert.equal(readWav(join(root, "public", updated.music.src)).duration, 9);
  assert.deepEqual(warnings, []);
  assert.equal(prepareCutMusic(root, config, updated, script), false);
  assert.equal(compile(4, 3).music.src, "music/bgm.wav");
  assert.equal(readFileSync(base, "utf8"), "original score");
});

test("an extended story score resolves late beat cues before the audio is generated", async () => {
  const { root } = example({ media: ["music/bgm.wav"] });
  const beats = gridBeats(80, 5);
  writeFileSync(beatsFile(join(root, "public", "music", "bgm.wav")), JSON.stringify({
    source: "synth:story", scored: true, beats, downbeats: [0, 3], cut: { open: 0, finish: 3 },
    sections: [{ mood: "intro", start: 0, end: 3 }, { mood: "resolve", start: 3, end: 5 }],
  }));
  const config = { music: { preset: "story", arc: [{ at: "open", mood: "intro" }, { at: "finish", mood: "resolve" }] } };
  const script = { scenes: [{ id: "open" }, { id: "finish" }] };
  const storyboard = { scenes: [
    { id: "open", type: "title", duration: 6, props: { title: "Open" } },
    { id: "finish", type: "title", duration: 3, props: { title: "Finish" }, shots: [
      { at: 0 }, { at: { beat: 1 }, zoom: 1.1 }, { at: 1.54, zoom: 1.05 },
    ] },
  ] };
  const compile = () => compileTimeline({ root, config, script, storyboard });
  const p = (...parts) => join(root, ...parts);
  const project = { p, paths: { timeline: p("plan", "timeline.json"), timings: p("plan", "timings.json") }, config };
  const first = compile();
  assert.deepEqual(first.errors, []);
  assert.equal(first.timeline.music.src, "music/bgm.wav");
  assert.ok(first.timeline.beats.includes(8.25));
  const baseManifest = await collectAudioManifest(project, first.timeline);
  assert.deepEqual(baseManifest.beatGrid.beatSamples, beats.map((beat) => Math.round(beat * 48000)));
  assert.equal(prepareCutMusic(root, config.music, first.timeline, script), true);
  const { timeline, errors } = compile();
  assert.deepEqual(errors, []);
  assert.match(timeline.music.src, /^music\/story-[a-f0-9]+\.wav$/);
  assert.equal(readWav(join(root, "public", timeline.music.src)).duration, 11);
  assert.deepEqual(timeline.scenes[1].shots.filter((s) => s.k !== undefined).map((s) => s.t), [0, 0.75, 1.5]);
  assert.ok(timeline.beats.includes(8.25));
  const manifest = await collectAudioManifest(project, timeline);
  assert.deepEqual(validateNamed("audio-manifest", manifest), []);
  assert.deepEqual(manifest.musicSections.map(({ mood, startSample, endSample }) => [mood, startSample, endSample]), [
    ["intro", 0, 288000], ["resolve", 288000, 432000],
  ]);
  assert.deepEqual(manifest.beatGrid.downbeatSamples, [0, 144000, 288000, 432000]);
  assert.ok(manifest.beatGrid.beatSamples.includes(396000));
  assert.equal(manifest.tracks.find(({ role }) => role === "music").assets[0].path, `public/${timeline.music.src}`);
});

test("line draws to cued points without shifting or previewing their values", () => {
  const times = linePointTimes({ duration: 12, cues: { start: 2, next: 2.2, last: 9 } }, 4, ["start", "next", null, "last"], 0.5);
  assert.deepEqual(times, [2, 2.2, 5.6, 9]);
  assert.equal(lineProgress(times, 2), 0);
  assert.equal(lineProgress(times, 2.2), 1);
  assert.equal(lineProgress(times, lineSegmentStart(5.6, 9)), 2);
  assert.equal(lineProgress(times, 9), 3);
  assert.equal(linePointTimes({ duration: 6 }, 2, ["missing"], 0), null);
});

test("compiled defaults break fade chains at chapter turns without overriding an authored fade", () => {
  const ex = example();
  const args = { ...ex, assets: ex.fetchedAssets };
  const render = () => compileTimeline(args).timeline.scenes;
  const cuts = render().slice(1).map((s) => s.transitionIn.type);
  assert.ok(cuts.includes("cut") && !cuts.join(" ").includes("fade fade fade"));
  const cut = cuts.indexOf("cut") + 1;
  ex.storyboard.scenes[cut].enter = "fade";
  assert.equal(render()[cut].transitionIn.type, "fade");
});

test("grades pass through the timeline without changing timing, captions or audio", () => {
  const ex = example();
  const { config, script, timings } = ex;
  const asset = ex.fetchedAssets.items[0];
  const source = { asset: asset.id };
  const storyboard = { scenes: script.scenes.map(({ id }) => ({ id, type: "media", props: { ...source }, backdrop: { ...source } })) };
  const args = { config, script, timings, storyboard, assets: { items: [asset] } };
  const compile = (input) => {
    const { timeline, errors } = compileTimeline(input);
    assert.deepEqual(errors, []);
    return timeline;
  };
  const baseline = compile(args);
  const scene = storyboard.scenes[0];
  const input = {
    ...args,
    config: { ...config, grade: { preset: "neutral" } },
    assets: { items: [{ ...asset, grade: { temperature: -0.1 } }] },
    storyboard: { scenes: [{ ...scene, props: { ...scene.props, grade: { exposure: 0.1 } }, backdrop: { ...scene.backdrop, grade: false } }, ...storyboard.scenes.slice(1)] },
  };
  const graded = compile(input);
  assert.deepEqual(graded.grade, input.config.grade);
  assert.deepEqual(graded.assets[asset.id].grade, input.assets.items[0].grade);
  assert.deepEqual(graded.scenes[0].props.grade, input.storyboard.scenes[0].props.grade);
  assert.equal(graded.scenes[0].backdrop.grade, false);
  delete graded.grade;
  delete graded.assets[asset.id].grade;
  delete graded.scenes[0].props.grade;
  delete graded.scenes[0].backdrop.grade;
  assert.deepEqual(graded, baseline);
});

test("grade clears survive v1 timeline serialization at every tier", () => {
  const scene = { id: "shot", type: "media", duration: 1 };
  const media = { asset: "still" };
  const compile = (project, asset, props, backdrop) => {
    const grade = (value) => value === undefined ? {} : { grade: value };
    const { timeline, errors } = compileTimeline({
      config: grade(project),
      assets: { items: [{ id: "still", kind: "image", file: "still.png", ...grade(asset) }] },
      script: { scenes: [{ id: scene.id }] },
      storyboard: { scenes: [{ ...scene, props: { ...media, ...grade(props) }, backdrop: { ...media, ...grade(backdrop) } }] },
    });
    assert.deepEqual(errors, []);
    const json = JSON.parse(JSON.stringify(timeline));
    assert.equal(json.version, 1);
    return [json, json.assets.still, json.scenes[0].props, json.scenes[0].backdrop];
  };
  for (const tier of compile()) assert.equal(Object.hasOwn(tier, "grade"), false);
  for (const clear of [false, { preset: "none" }]) {
    for (const i of [0, 1, 2, 3]) {
      const grades = Array.from({ length: 4 }, () => ({ exposure: 0.2 }));
      grades[i] = clear;
      assert.deepEqual(compile(...grades).map((tier) => tier.grade), grades);
    }
  }
});

test("word scrims follow the effective grade on footage and backdrops", () => {
  const { root, fetchedAssets } = example();
  const asset = fetchedAssets.items[0];
  const source = { asset: asset.id };
  writeFileSync(join(root, "public", asset.file.replace(/\.jpg$/, ".luma.json")), JSON.stringify({ w: 1, h: 1, frames: [Buffer.of(100).toString("base64")] }));
  const word = { type: "word", text: "AB", color: "#ffffff", at: 1 };
  const footage = { id: "clip", type: "footage", props: { ...source, dim: 0 }, overlays: [word] };
  const backdrop = { id: "plate", type: "title", props: { title: "Plate" }, backdrop: { ...source, dim: 0 }, overlays: [word] };
  const grade = { exposure: 0.5 };
  const scrims = (scenes, projectGrade, assetGrade) => {
    const { timeline, errors } = compileTimeline({
      root, config: { grade: projectGrade }, assets: { items: [{ ...asset, grade: assetGrade }] },
      script: { scenes: scenes.map(({ id }) => ({ id })) }, storyboard: { scenes },
    });
    assert.deepEqual(errors, []);
    return timeline.scenes.map((s) => s.overlays[0].scrim);
  };
  assert.deepEqual(scrims([footage, backdrop]), [undefined, undefined]);
  assert.deepEqual(scrims([footage, backdrop], grade), [0.51, 0.51]);
  assert.deepEqual(scrims([{ ...footage, props: { ...footage.props, grade: false } },
    { ...backdrop, backdrop: { ...backdrop.backdrop, grade: { exposure: 0 } } }], undefined, grade), [undefined, undefined]);
  assert.deepEqual(scrims([{ ...footage, overlays: [{ ...word, scrim: 0 }] }], grade), [0]);
});

test("word scrims sample media after input space conversion and LUT grading", () => {
  const { root, fetchedAssets } = example({ media: ["luts/bright.cube"] });
  const asset = fetchedAssets.items[0];
  const luma = asset.file.replace(/\.jpg$/, ".luma.json");
  const grid = { w: 1, h: 1, frames: [Buffer.of(99).toString("base64")] };
  const rgbFrames = [Buffer.of(200, 60, 32).toString("base64")];
  writeFileSync(join(root, "public", luma), JSON.stringify({ ...grid, rgbFrames }));
  const legacy = "assets/legacy.jpg";
  writeFileSync(join(root, "public", legacy), "");
  writeFileSync(join(root, "public", "assets/legacy.luma.json"), JSON.stringify(grid));
  const writeCube = (name, row) => {
    const file = `luts/${name}.cube`;
    const rows = Array.from({ length: 8 }, (_, i) => row(i & 1, (i >> 1) & 1, i >> 2).join(" "));
    writeFileSync(join(root, "public", file), `LUT_3D_SIZE 2\n${rows.join("\n")}\n`);
    return { file, license: "CC0", source: "test" };
  };
  const bright = writeCube("bright", () => [1, 1, 1]);
  const dark = writeCube("dark", () => [0, 0, 0]);
  const saturatedRed = writeCube("saturated-red", () => [1, 0, 0]);
  const red = writeCube("red", (r) => [r, r, r]);
  const identity = writeCube("identity", (r, g, b) => [r, g, b]);
  const word = { type: "word", text: "AB", color: "#ffffff", at: 1 };
  const footage = { id: "clip", type: "footage", props: { asset: asset.id, dim: 0 }, overlays: [word] };
  const title = { id: "title", type: "title", props: { title: "Title" }, backdrop: { asset: asset.id, dim: 0 }, overlays: [word] };
  const compile = (media, scene = footage, grade) => {
    const { timeline, errors } = compileTimeline({
      root, config: { grade }, assets: { items: [{ ...asset, ...media }] },
      script: { scenes: [{ id: scene.id }] }, storyboard: { scenes: [scene] },
    });
    assert.deepEqual(errors, []);
    const [compiled] = timeline.scenes;
    const sample = lumaAt(root, compiled, timeline.assets, timeline.fps, 1, grade);
    return { px: sample.px, scrim: compiled.overlays[0].scrim, timeline };
  };

  const scarlet = compile({ lut: saturatedRed });
  assert.deepEqual([...scarlet.px], [Math.fround(0.2126)]);
  assert.equal(scarlet.scrim, 0.17);
  assert.equal(compile({ lut: saturatedRed }, { ...title, backdrop: { ...title.backdrop, dim: 0.1 } }).scrim, undefined);
  const baseline = compile({});
  assert.deepEqual(baseline.px, Buffer.of(99));
  assert.equal(baseline.scrim, undefined);
  assert.equal(JSON.stringify(compile({ colorSpace: "rec709" }).timeline), JSON.stringify(baseline.timeline));
  assert.deepEqual(compile({ lut: identity }).px, baseline.px);
  for (const scene of [footage, title]) {
    const light = compile({ lut: bright }, scene);
    assert.deepEqual([...light.px], [1]);
    assert.equal(light.scrim, 1);
    const grade = { exposure: 0.5 };
    assert.ok(compile({}, scene, grade).scrim > 0);
    const shade = compile({ lut: dark }, scene, grade);
    assert.deepEqual([...shade.px], [0]);
    assert.equal(shade.scrim, undefined);
  }
  const gray = (v) => [Math.fround(srgbDecode(v / 255))];
  const p3 = 0.2126 * srgbDecode(217 / 255) + 0.7152 * srgbDecode(42 / 255) + 0.0722 * srgbDecode(3 / 255);
  assert.deepEqual([...compile({ colorSpace: "display-p3" }).px], [Math.fround(p3)]);
  assert.deepEqual([...compile({ lut: red }).px], gray(200));
  assert.deepEqual([...compile({ colorSpace: "display-p3", lut: red }).px], gray(217));
  assert.deepEqual([...compile({ colorSpace: "display-p3", lut: red }, footage, { exposure: -0.5 }).px], gray(108.5));
  assert.equal(compile({ colorSpace: "display-p3", lut: red }, footage, { exposure: -0.5 }).scrim, undefined);
  const beforeUpgrade = compile({ file: legacy });
  assert.deepEqual(beforeUpgrade.px, baseline.px);
  assert.deepEqual([...compile({ file: legacy, lut: red }).px], gray(99));
  writeFileSync(join(root, "public", "assets/legacy.luma.json"), JSON.stringify({ ...grid, rgbFrames }));
  assert.equal(JSON.stringify(compile({ file: legacy }).timeline), JSON.stringify(beforeUpgrade.timeline));
  assert.deepEqual([...compile({ file: legacy, lut: red }).px], gray(200));
  assert.equal(compile({ lut: bright }, { ...footage, overlays: [{ ...word, scrim: 0 }] }).scrim, 0);
});

test("MediaFill retains its legacy CSS and interpolates the visible span of a word", () => {
  assert.equal(mediaDimGradient(), "linear-gradient(180deg, rgba(0,0,0,0.21) 0%, rgba(0,0,0,0.35) 60%, rgba(0,0,0,0.6499999999999999) 100%)");
  assert.equal(mediaDimGradient(0), "linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 60%, rgba(0,0,0,0.3) 100%)");
  assert.equal(mediaDimTransmission(0.8, 1, 1), 1 - 0.9);
  assert.equal(mediaDimTransmission(0, -0.4, 0.4), 1);
  assert.ok(Math.abs(mediaDimTransmission(0, 0.4, 0.8) - 0.9625) < 1e-12);
});

test("automatic word scrims use the MediaFill gradient once, in the output aspect", () => {
  const { root, fetchedAssets } = example({ media: ["luts/gray.cube"] });
  const asset = fetchedAssets.items[0];
  const luma = join(root, "public", asset.file.replace(/\.jpg$/, ".luma.json"));
  const lut = { file: "luts/gray.cube", license: "CC0", source: "test" };
  writeFileSync(join(root, "public", lut.file), `LUT_3D_SIZE 2\n${"0.94 0.94 0.94\n".repeat(8)}`);
  const words = [0.15, 0.6, 0.85].map((y) => ({ type: "word", text: "AB", color: "#ffffff", at: 1, y }));
  const overlays = [...words, { ...words[0], scrim: 0 }, { ...words[2], scrim: 0.42 }];
  for (const legacy of [false, true]) {
    writeFileSync(luma, JSON.stringify({ w: 1, h: 1, frames: [Buffer.of(245).toString("base64")],
      ...(!legacy && { rgbFrames: [Buffer.of(245, 245, 245).toString("base64")] }) }));
    for (const useLut of [false, true]) for (const aspect of ["16:9", "9:16"]) {
      const sample = useLut ? 240 : 245;
      const compile = (scene) => {
        const { timeline, errors } = compileTimeline({
          root, config: { aspect }, assets: { items: [{ ...asset, ...(useLut && { lut }) }] },
          script: { scenes: [{ id: scene.id }] }, storyboard: { scenes: [scene] },
        });
        assert.deepEqual(errors, []);
        return timeline;
      };
      const id = "plate";
      const source = { asset: asset.id };
      const scrims = ({ scenes }) => scenes[0].overlays.map((o) => o.scrim ?? 0);
      for (const dim of [undefined, 0.38, 0]) {
        const timeline = compile({ id, type: "title", props: { title: "Plate" },
          backdrop: { ...source, ...(dim !== undefined && { dim }) }, overlays });
        const expectedDim = dim ?? 0.62;
        assert.equal(timeline.scenes[0].backdrop.dim, expectedDim);
        const [top, mid, bottom] = words.map((word) => {
          const [, y0, , y1] = wordBox(word, timeline.width, timeline.height);
          return scrimFor(1, sample * mediaDimTransmission(expectedDim, y0, y1));
        });
        assert.deepEqual(scrims(timeline), [top, mid, bottom, 0, 0.42]);
        if (dim === 0.38) assert.ok(top > mid && mid > bottom);
        if (dim === 0) assert.ok(top === mid && mid >= bottom);
      }
      for (const type of ["footage", "parallax"]) {
        const unchanged = scrimFor(1, sample);
        assert.deepEqual(scrims(compile({ id, type, props: { ...source, dim: 0.7 },
          backdrop: { ...source, dim: 0.38 }, overlays })), [unchanged, unchanged, unchanged, 0, 0.42]);
      }
    }
  }
});

test("layered word scrims sample the calm backdrop, not the authored media move", () => {
  const { root, fetchedAssets } = example({ media: ["luts/gray.cube"] });
  const asset = fetchedAssets.items[0];
  const luma = asset.file.replace(/\.jpg$/, ".luma.json");
  writeFileSync(join(root, "public", luma), JSON.stringify({ w: 2, h: 1, frames: [Buffer.of(0, 255).toString("base64")] }));
  const base = { type: "title", duration: 8, backdrop: { asset: asset.id, motion: "left", dim: 0 } };
  const sample = (scene) => wordBackgroundLuminance(root, scene, { [asset.id]: { ...asset, luma } }, 30, 8, undefined, [0.499, 0.14, 0.501, 0.18], 320, 160);
  assert.ok(sample(base) > 0.99);
  assert.ok(Math.abs(sample({ ...base, layers: { background: { depth: 0 } } }) - 0.5) < 1e-9);
  assert.equal(sample({ ...base, layers: { background: { depth: 0.15 } } }), 0);
});

test("automatic backdrop word scrims sample bright rows before averaging contrast", () => {
  const { root, fetchedAssets } = example({ media: ["luts/gray.cube"] });
  const asset = fetchedAssets.items[0];
  const luma = join(root, "public", asset.file.replace(/\.jpg$/, ".luma.json"));
  const file = "luts/gray.cube";
  const rows = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2].map((v) => v * (182 / 194)).join(" "));
  writeFileSync(join(root, "public", file), `LUT_3D_SIZE 2\n${rows.join("\n")}\n`);
  for (const useLut of [false, true]) {
    const px = Buffer.concat([Buffer.alloc(12, useLut ? 194 : 182), Buffer.alloc(4)]);
    const rgb = Buffer.from([...px].flatMap((v) => [v, v, v]));
    writeFileSync(luma, JSON.stringify({ w: 4, h: 4, frames: [px.toString("base64")],
      ...(useLut && { rgbFrames: [rgb.toString("base64")] }) }));
    const { timeline, errors } = compileTimeline({
      root, config: { width: 1080, height: 1080 },
      assets: { items: [{ ...asset, ...(useLut && { lut: { file, license: "CC0", source: "test" } }) }] },
      script: { scenes: [{ id: "plate" }] },
      storyboard: { scenes: [{
        id: "plate", type: "title", props: { title: "Plate" }, backdrop: { asset: asset.id, dim: 0, motion: "none" },
        overlays: [{ type: "word", text: "AB", color: "#ffffff", at: 1, y: 0.75, size: 216 }],
      }] },
    });
    assert.deepEqual(errors, []);
    // Half the word crosses bright sky (mean transmission .92875), the other half black ground.
    assert.equal(timeline.scenes[0].overlays[0].scrim, 0.09);
  }
});

test("mixed-source scenes dissolve across the visual cut without shifting narration or captions", () => {
  const read = (file) => JSON.parse(readFileSync(join(ROOT, "examples", "mixed-source", file), "utf8"));
  const config = read("onevideo.json");
  const script = read("plan/script.json");
  const storyboard = read("plan/storyboard.json");
  const assets = read("plan/assets.json");
  assets.items = assets.items.map((a) => ({
    ...a, file: `assets/${a.id}.${a.kind === "video" ? "mp4" : "jpg"}`,
    ...(a.generate && { license: "generated" }),
  }));
  const timings = { scenes: Object.fromEntries(storyboard.scenes.map((s, i) => [s.id, {
    file: `audio/${s.id}.wav`, duration: 10 - s.hold,
    lines: [{ text: script.scenes[i].narration, start: 0.15, end: 2 }],
  }])) };
  const { errors, timeline } = compileTimeline({ config, script, storyboard, assets, timings });
  assert.deepEqual(errors, []);
  const { scenes, narration, captions } = timeline;
  assert.deepEqual(scenes.map((s) => [
    s.props.asset, timeline.assets[s.props.asset].kind, timeline.assets[s.props.asset].generated ?? false,
  ]), [["launch", "video", false], ["bootprint", "image", false], ["horizon", "image", true]]);
  assert.equal(timeline.assets.horizon.credit, null);
  assert.equal(timeline.totalFrames, 900);
  assert.deepEqual(scenes.map((s) => [s.from, s.durationInFrames, s.audio]), [
    [0, 300, "audio/launch.wav"], [300, 300, "audio/bootprint.wav"], [600, 300, "audio/horizon.wav"],
  ]);
  assert.deepEqual(scenes.slice(1).map((s) => s.transitionIn), [
    { type: "fade", frames: 18, lead: 9, direction: "left" },
    { type: "fade", frames: 21, lead: 10, direction: "left" },
  ]);
  assert.deepEqual(scenes.slice(0, -1).map((s) => s.transitionOut), [
    { type: "fade", frames: 18, tail: 9, direction: "left", nextOpaque: true },
    { type: "fade", frames: 21, tail: 11, direction: "left", nextOpaque: true },
  ]);
  assert.deepEqual(narration, [[0.15, 2], [10.15, 12], [20.15, 22]]);
  assert.deepEqual(captions.items.map((line) => [line.start, line.end]), narration);

  const portrait = compileTimeline({
    config: { ...config, aspect: "9:16", width: undefined, height: undefined }, script, storyboard, assets, timings,
  });
  assert.deepEqual(portrait.errors, []);
  assert.deepEqual([portrait.timeline.width, portrait.timeline.height], [1080, 1920]);
  assert.deepEqual(portrait.timeline.scenes.slice(1).map((s) => [s.type, s.props.fit, s.props.portraitFit]), [
    ["media", "contain", "cover"], ["media", "contain", "cover"],
  ]);
  assert.equal(portrait.timeline.scenes[0].props.portraitBackdropBlur, 34);
  assert.deepEqual(portrait.timeline.scenes.map((s) => s.transitionIn), scenes.map((s) => s.transitionIn));
  assert.deepEqual(portrait.timeline.narration, narration);
  assert.deepEqual(portrait.timeline.captions, {
    ...captions,
    items: captions.items.map((item) => item.scene === "launch" ? item : { ...item, y: 0.36 }),
  });

  delete assets.items.find((a) => a.id === "horizon").file;
  assert.deepEqual(compileTimeline({ config, script, storyboard, assets, timings }).errors, [
    'asset "horizon" not fetched yet; run: onevideo assets fetch',
  ]);
});

const lines = [{ text: "1990年，全球第一", start: 0.2, end: 2.2 }, { text: "36年后，苹果排第一", start: 2.5, end: 4.5 }];

test("phraseTime interpolates inside a line and spans punctuation", () => {
  assert.equal(phraseTime(lines, "1990年"), 0.2);
  const t = phraseTime(lines, "苹果");
  assert.ok(t > 2.5 && t < 4.5);
  assert.equal(phraseTime(lines, "不存在"), null);
  // Digits weigh 1.6 syllables: "36年后" is 5.2 of the line's 10.2, so 苹果 lands past the middle.
  const share = (phraseTime(lines, "苹果") - 2.5) / 2;
  assert.ok(Math.abs(share - 5.2 / 10.2) < 1e-9);
});

test("resolveAt accepts seconds, negative seconds, phrases and {phrase, offset}", () => {
  assert.deepEqual(resolveAt(1.5, lines, 6), { t: 1.5 });
  assert.deepEqual(resolveAt(-1, lines, 6), { t: 5 });
  assert.ok(Math.abs(resolveAt({ phrase: "36年后", offset: -0.4 }, lines, 6).t - (2.1 - CUE_LEAD)) < 1e-9, "phrase cues lead the voice");
  assert.match(resolveAt("缺失", lines, 6).error, /not found/);
  assert.match(resolveAt({ offset: 1 }, lines, 6).error, /invalid cue/);
});

test("mergeTheme merges nested objects one level deep", () => {
  const m = mergeTheme({ colors: { a: 1, b: 2 }, background: "grid" }, { colors: { b: 3 }, background: "stars" });
  assert.deepEqual(m, { colors: { a: 1, b: 3 }, background: "stars" });
});

test("researchSources dedupes and keeps sources without URLs", () => {
  const src = researchSources({
    facts: [
      { source: { publisher: "Reuters", title: "定价", date: "2026-06-11" } },
      { source: { publisher: "Reuters", title: "定价", date: "2026-06-11", url: "https://x" } },
    ],
    sources: [{ publisher: "FT", title: "Global 500" }],
  });
  assert.deepEqual(src, [{ line: "Reuters · 定价 · 2026-06-11", url: "https://x" }, { line: "FT · Global 500", url: null }]);
});

test("sourceList appends asset credits; generated assets are not named in the video", () => {
  const list = sourceList({ facts: [] }, { items: [{ title: "Falcon", author: "NASA", license: "PD (NASA)" }, { license: "generated", author: "gpt-image-2.5" }] });
  assert.deepEqual(list, ["图片：Falcon · NASA · PD (NASA)"]);
  assert.equal(credit({ license: "generated" }), null);
  const used = sourceList({ facts: [] }, { items: [{ id: "a", title: "A", license: "CC0" }, { id: "b", title: "B", license: "CC0" }] }, [], new Set(["b"]));
  assert.deepEqual(used, ["图片：B · CC0"]);
});

test("compileTimeline on the SpaceX example: frames, captions, cues, chapters, music credit", () => {
  const ex = example({ media: ["sfx/whoosh.wav", "sfx/pop.wav", "music/inspired.mp3"] });
  const { timeline, errors } = compileTimeline({ ...ex, assets: ex.fetchedAssets });
  assert.deepEqual(errors, []);
  assert.equal(timeline.width, 1920);
  assert.deepEqual(timeline.scenes.find((s) => s.id === "race").backdrop, { asset: "pad-night", dim: 0.8, blur: 12, motion: "none", startFrom: 0 });
  assert.ok(timeline.scenes.filter((s) => s.id !== "credits").every((s) => s.backdrop), "every content scene has footage behind it");
  assert.equal(timeline.scenes.length, ex.storyboard.scenes.length);
  let frame = 0;
  for (const s of timeline.scenes) {
    assert.equal(s.from, frame, `scene ${s.id} is contiguous`);
    frame += s.durationInFrames;
  }
  assert.equal(timeline.totalFrames, frame);
  const nLines = Object.values(ex.timings.scenes).reduce((n, s) => n + s.lines.length, 0);
  assert.equal(timeline.captions.items.length, nLines);
  for (const c of timeline.captions.items) assert.ok(c.end > c.start && c.end <= timeline.duration + 1e-6);
  const race = timeline.scenes.find((s) => s.id === "race");
  assert.ok(race.cues.y1990 < race.cues.y2026);
  assert.deepEqual(timeline.chapters.map((c) => c.title).slice(0, 2), ["上市", "36 年市值榜"]);
  assert.equal(timeline.music.credit, ex.config.music.credit);
  const synth = compileTimeline({ ...example(), config: { ...ex.config, music: { preset: "pulse" } }, assets: ex.fetchedAssets });
  assert.equal(synth.timeline.music.credit, "OneVideo 程序化合成");
});

test("compileTimeline drops the caption under a quote the narrator reads aloud", () => {
  const ex = example();
  const quote = ex.storyboard.scenes.find((s) => s.type === "quote");
  const line = ex.timings.scenes[quote.id].lines.map((l) => l.text).join("，") + "。";
  const run = (patch) => {
    const sb = structuredClone(ex.storyboard);
    Object.assign(sb.scenes.find((s) => s.id === quote.id), patch(sb.scenes.find((s) => s.id === quote.id)));
    return compileTimeline({ ...ex, storyboard: sb, assets: null }).timeline.scenes.find((s) => s.id === quote.id).captions;
  };
  assert.equal(run((s) => ({ props: { ...s.props, text: line } })), false, "same words, different punctuation");
  assert.equal(run((s) => ({ props: { ...s.props, text: "另一句话" } })), true);
  assert.equal(run((s) => ({ props: { ...s.props, text: line }, captions: true })), true, "an explicit captions flag wins");
});

test("caption presets and author emphasis are opt-in and compile from the aligned line text only", () => {
  const ex = example();
  const plain = compileTimeline({ ...ex, assets: ex.fetchedAssets });
  assert.deepEqual(plain.errors, []);
  assert.deepEqual(Object.keys(plain.timeline.captions), ["enabled", "style", "items"]);
  assert.ok(plain.timeline.captions.items.every((c) => !Object.hasOwn(c, "emphasis")));
  const { scene, text } = plain.timeline.captions.items[0];
  const phrase = Array.from(text).slice(0, 3).join("");
  const storyboard = { ...ex.storyboard, scenes: ex.storyboard.scenes.map((sc) => sc.id === scene
    ? { ...sc, captionEmphasis: [phrase, "no matching phrase"] } : sc) };
  const enhanced = compileTimeline({ ...ex, assets: ex.fetchedAssets, storyboard, config: {
    ...ex.config, captions: { ...ex.config.captions, preset: "archive-strip" },
  } });
  assert.deepEqual(enhanced.errors, []);
  const { preset, items, ...track } = enhanced.timeline.captions;
  assert.equal(preset, "archive-strip");
  assert.deepEqual(items[0].emphasis[0], { start: 0, end: phrase.length });
  assert.ok(items.filter((c) => c.scene !== scene).every((c) => !Object.hasOwn(c, "emphasis")));
  assert.deepEqual({ ...enhanced.timeline, captions: { ...track, items: items.map(({ emphasis, ...item }) => item) } }, plain.timeline);
});

test("caption styles inherit per field and a phrase cue targets the line before visual lead is applied", () => {
  const config = { captions: { style: "word-cards", preset: "documentary-bar" } };
  const script = { scenes: [{ id: "a" }, { id: "b" }] };
  const scene = { id: "a", type: "title", cues: { result: "结果", reset: 2 } };
  const lines = [
    { text: "开场。", start: 0, end: 1 },
    { text: "结果是 NASA 8天。", start: 1, end: 2 },
    { text: "结尾。", start: 2, end: 3 },
  ];
  const run = (a) => compileTimeline({ config, script,
    storyboard: { scenes: [a, { id: "b", type: "title" }] },
    timings: { scenes: { a: { duration: 3, lines }, b: { duration: 3, lines } } },
  });
  const plain = run(scene);
  const styled = run({ ...scene, captionStyle: "kinetic", captionPreset: "archive-strip",
    captionCues: { result: { style: "word-cards" }, reset: { preset: "default" } } });
  assert.deepEqual(styled.errors, []);
  assert.equal(styled.timeline.scenes[0].cues.result, 1 - CUE_LEAD);
  const before = plain.timeline.captions.items;
  const after = styled.timeline.captions.items;
  assert.ok(before.every((line) => !Object.hasOwn(line, "style") && !Object.hasOwn(line, "preset")));
  assert.deepEqual(after.slice(0, 3).map(({ style, preset, pages }) => [style, preset, !!pages]), [
    ["kinetic", "archive-strip", true], [undefined, "archive-strip", true], ["kinetic", "default", true],
  ]);
  assert.deepEqual(after.map((item) => item.pages), before.map((item) => item.pages));
  assert.deepEqual(after.slice(3), before.slice(3));
  assert.deepEqual(after.map((item) => item.words), before.map((item) => item.words));
  assert.equal(toSrt(after), toSrt(before));
  assert.equal(toVtt(after), toVtt(before));
  const invalid = run({ ...scene, cues: { ...scene.cues, also: 1.5, hold: 3.01 },
    captionCues: { missing: { style: "line" }, result: { style: "line" }, also: { style: "karaoke" }, hold: { preset: "default" } } });
  assert.deepEqual(invalid.errors, [
    'scene "a" captionCues."missing": unknown cue "missing"',
    'scene "a" captionCues."also": multiple overrides target caption line 2',
    'scene "a" captionCues."hold": cue is outside a caption line',
  ]);
});

test("caption overrides keep the project presentation text at each frame", () => {
  const text = "到溅落这一天，日期相差8天。";
  const scenes = [{ id: "dates", from: 0, lines: [{ text, start: 0, end: 4 }] }];
  const run = (style, override) => compileCaptions(scenes, { style }, {
    width: 1920, height: 1080, fps: 30, place: () => {},
    captionScenes: new Map([["dates", { captionStyle: override }]]),
  }).items[0];
  for (const [project, override] of [["line", "word-cards"], ["word-cards", "line"]]) {
    const before = run(project);
    const after = run(project, override);
    assert.equal(after.style, override);
    assert.deepEqual(after.pages, before.pages);
    if (project === "word-cards") assert.ok(before.pages.length > 1);
    for (let frame = 0; frame < 120; frame++) {
      const result = captionPresentationAt(after, frame / 30, override === "word-cards");
      assert.equal(result.text, captionPresentationAt(before, frame / 30, false).text);
      if (override === "word-cards") assert.equal(result.card.page.words.map((word) => word.text).join(""), text);
    }
  }
});

test("end-relative caption cues at a shared boundary select the following line", () => {
  const lines = [{ text: "First", start: 0, end: 0.1 }, { text: "Second", start: 0.1, end: 2.3 }];
  const { timeline, errors } = compileTimeline({
    config: {},
    script: { scenes: [{ id: "a" }] },
    storyboard: { scenes: [{ id: "a", type: "title", hold: 0, cues: { boundary: -2.2 },
      captionCues: { boundary: { style: "kinetic" } } }] },
    timings: { scenes: { a: { duration: 2.3, lines } } },
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(timeline.captions.items.map(({ style }) => style), [undefined, "kinetic"]);
});

test("compileTimeline reports a cue phrase missing from narration", () => {
  const ex = example();
  const sb = structuredClone(ex.storyboard);
  sb.scenes.find((s) => s.id === "race").cues.bogus = "没有这句";
  const { errors } = compileTimeline({ ...ex, storyboard: sb, assets: null });
  assert.ok(errors.some((e) => /cue "bogus"/.test(e)));
});

test("compileTimeline: a provided music file needs a credit", () => {
  const ex = example({ media: ["sfx/whoosh.wav", "sfx/pop.wav", "music/track.mp3"] });
  const config = { ...ex.config, music: { file: "music/track.mp3" } };
  const { timeline, warnings } = compileTimeline({ ...ex, config, assets: null });
  assert.equal(timeline.music.src, "music/track.mp3");
  assert.ok(warnings.some((w) => /credit/.test(w)));
});

test("compileTimeline reports an unfetched asset instead of throwing", () => {
  const ex = example();
  const sb = structuredClone(ex.storyboard);
  sb.scenes[0] = { ...sb.scenes[0], props: { ...sb.scenes[0].props, asset: "rocket" } };
  const { errors } = compileTimeline({ ...ex, storyboard: sb, assets: { items: [{ id: "rocket", query: "falcon 9" }] } });
  assert.ok(errors.some((e) => /asset "rocket" not fetched/.test(e)));
});

test("boundaryTransition: enter wins over exit over theme; overlap is capped by the shorter scene", () => {
  const a = { durationInFrames: 300, exit: "wipe" };
  const b = { durationInFrames: 300, enter: { type: "whip", duration: 0.4, direction: "up" } };
  assert.deepEqual(boundaryTransition(a, b, { transition: "fade" }, 30), { type: "whip", frames: 12, lead: 6, direction: "up", sfx: undefined });
  assert.equal(boundaryTransition(a, { durationInFrames: 300 }, { transition: "fade" }, 30).type, "wipe");
  assert.equal(boundaryTransition({ durationInFrames: 300 }, { durationInFrames: 300 }, { transition: "zoom" }, 30).type, "zoom");
  assert.equal(boundaryTransition(a, { durationInFrames: 20, enter: "iris" }, {}, 30).frames, 8);
  assert.equal(boundaryTransition(a, { durationInFrames: 300, enter: "cut" }, {}, 30).frames, 0);
});

test("chapter transitions are opt-in, preserve continuity, and yield to authored transitions", () => {
  const theme = { transition: "fade", chapterTransition: { type: "wipe", duration: 0.6, direction: "up" } };
  const a = { durationInFrames: 90, type: "title" };
  const b = { durationInFrames: 20, type: "chapter" };
  assert.equal(boundaryTransition(a, b, theme, 30).type, "fade");
  const chapter = (prev, next, style = theme) => boundaryTransition(prev, next, style, 30, { chapterTurn: true, consecutiveFades: 1 });
  assert.deepEqual(chapter(a, b), { type: "wipe", direction: "up", frames: 8, lead: 4, sfx: undefined });
  assert.equal(chapter(a, b, { transition: "fade" }).type, "cut");
  assert.equal(chapter({ ...a, exit: "dip" }, b).type, "dip");
  assert.equal(chapter({ ...a, exit: "dip" }, { ...b, enter: "push" }).type, "push");
  assert.equal(chapter({ ...a, type: "device" }, { ...b, type: "device" }).type, "cut");
  const inherited = { ...b, type: "canvas", props: { inherit: true } };
  const prevCanvas = { ...a, type: "canvas" };
  assert.deepEqual(chapter(prevCanvas, inherited), chapter(prevCanvas, inherited, { transition: "fade" }));
  assert.equal(boundaryTransition(prevCanvas, inherited, theme, 30, { chapterTurn: true }).type, "fade");
});

test("transition easing belongs to the winning spec and does not override continuity or cuts", () => {
  const theme = { transition: { type: "zoom", easing: "ease-out" }, chapterTransition: { type: "dip", easing: "linear" } };
  const prev = { type: "title", durationInFrames: 90 };
  const next = { type: "chapter", durationInFrames: 20 };
  const boundary = (a, b, chapterTurn = true) => boundaryTransition(a, b, theme, 30, { chapterTurn });
  assert.equal(boundary(prev, next, false).easing, "ease-out");
  assert.deepEqual(boundary(prev, next), { type: "dip", frames: 8, lead: 4, direction: "left", easing: "linear", sfx: undefined });
  const exit = { type: "slide", easing: "ease-in-out" };
  assert.equal(boundary({ ...prev, exit }, next).easing, "ease-in-out");
  assert.equal(Object.hasOwn(boundary({ ...prev, exit }, { ...next, enter: "fade" }), "easing"), false);
  assert.equal(Object.hasOwn(boundary(prev, { ...next, enter: { type: "cut", easing: "linear" } }), "easing"), false);
  assert.equal(Object.hasOwn(boundary({ ...prev, type: "device" }, { ...next, type: "device" }), "easing"), false);
  assert.equal(Object.hasOwn(boundary({ ...prev, type: "canvas" }, { ...next, type: "canvas", props: { inherit: true } }), "easing"), false);
});

test("compiling an internal easing writes both sides but does not change timing or audio/caption tracks", () => {
  const ex = example();
  const storyboard = { scenes: structuredClone(ex.storyboard.scenes.slice(0, 2)) };
  const script = { scenes: ex.script.scenes.slice(0, 2) };
  const [first, last] = storyboard.scenes;
  const compile = () => compileTimeline({ ...ex, storyboard, script, assets: ex.fetchedAssets });
  first.enter = { type: "fade" };
  last.enter = { type: "wipe" };
  last.exit = { type: "fade" };
  const before = compile();
  first.enter.easing = "linear";
  last.enter.easing = "ease-out";
  last.exit.easing = "linear";
  const after = compile();
  assert.deepEqual(before.errors, []);
  assert.deepEqual(after.errors, []);
  assert.ok(before.timeline.narration.length > 0);
  assert.ok(before.timeline.captions.items.length > 0);
  for (const key of ["narration", "captions", "music", "sfx", "totalFrames"]) assert.deepEqual(after.timeline[key], before.timeline[key]);
  assert.deepEqual(after.timeline.scenes.map(({ from, durationInFrames }) => [from, durationInFrames]), before.timeline.scenes.map(({ from, durationInFrames }) => [from, durationInFrames]));
  const [a, b] = after.timeline.scenes;
  assert.deepEqual(a.transitionOut, { ...before.timeline.scenes[0].transitionOut, easing: "ease-out" });
  assert.deepEqual(b.transitionIn, { ...before.timeline.scenes[1].transitionIn, easing: "ease-out" });
  assert.deepEqual(a.transitionIn, before.timeline.scenes[0].transitionIn);
  assert.deepEqual(b.transitionOut, before.timeline.scenes[1].transitionOut);
});

test("editorial intents apply above continuity and defaults but below both explicit sides", () => {
  const prev = { type: "canvas", durationInFrames: 90 };
  const next = { type: "canvas", props: { inherit: true }, durationInFrames: 20 };
  const theme = { transition: "whip", chapterTransition: "slide" };
  const join = (a, b) => boundaryTransition(a, b, theme, 30, { chapterTurn: true, consecutiveFades: 2 });
  for (const [transitionIntent, type] of [["same-space", "fade"], ["evidence-drill", "through"], ["chapter-break", "wipe"], ["time-jump", "dip"]]) {
    const b = join(prev, { ...next, transitionIntent });
    assert.deepEqual([b.type, b.intent, b.frames, b.lead], [type, transitionIntent, 8, 4]);
  }
  const intended = { ...next, transitionIntent: "evidence-drill" };
  assert.equal(join({ ...prev, exit: "cut" }, intended).type, "cut");
  assert.equal(join({ ...prev, exit: "cut" }, { ...intended, enter: "zoom" }).type, "zoom");
  assert.equal(join(prev, { ...intended, enter: "zoom" }).intent, undefined);
  assert.equal(join({ ...prev, type: "device" }, { ...next, type: "device", transitionIntent: "same-space" }).frames, 0);
});

test("boundary precedence drops each winner's metadata as the next fallback takes over", () => {
  const prev = { type: "canvas", durationInFrames: 120, exit: { type: "whip", direction: "up", easing: "ease-out", sfx: "exit" } };
  const next = { type: "canvas", durationInFrames: 120, props: { inherit: true }, transitionIntent: "time-jump",
    enter: { type: "through", duration: 0.3, direction: "right", easing: "linear", focus: [0.2, 0.7], sfx: "enter" } };
  const theme = { chapterTransition: { type: "wipe", direction: "down", easing: "linear" }, transition: "zoom" };
  const choose = (chapterTurn = true) => boundaryTransition(prev, next, theme, 30, { chapterTurn });
  assert.deepEqual(choose(), { type: "through", frames: 9, lead: 4, direction: "right", sfx: "enter", easing: "linear", focus: [0.2, 0.7] });
  delete next.enter;
  assert.deepEqual(choose(), { type: "whip", frames: 10, lead: 5, direction: "up", sfx: "exit", easing: "ease-out" });
  delete prev.exit;
  assert.deepEqual(choose(), { type: "dip", frames: 21, lead: 10, direction: "left", sfx: undefined, intent: "time-jump" });
  delete next.transitionIntent;
  assert.deepEqual(choose(), { type: "fade", frames: 15, lead: 7, direction: "left", sfx: undefined });
  prev.type = next.type = "device";
  assert.deepEqual(choose(), { type: "cut", frames: 0, lead: 0, direction: "left", sfx: undefined });
  next.props.device = "phone";
  assert.deepEqual(choose(), { type: "wipe", frames: 15, lead: 7, direction: "down", sfx: undefined, easing: "linear" });
  assert.deepEqual(choose(false), { type: "zoom", frames: 14, lead: 7, direction: "left", sfx: undefined });
  delete theme.transition;
  assert.deepEqual(choose(false), { type: "fade", frames: 15, lead: 7, direction: "left", sfx: undefined });
});

test("40% caps each side of a short join and both tracks share one odd frame window", () => {
  for (const [left, right, expected] of [[18, 60, 7], [60, 18, 7], [18, 15, 6]]) {
    const scenes = [left, right].map((frames, i) => ({
      id: `s${i}`, type: "title", duration: frames / 30, props: { title: `Title ${i}` },
    }));
    const compile = () => compileTimeline({
      config: { fps: 30 }, script: { scenes: scenes.map(({ id }) => ({ id })) }, storyboard: { scenes },
    });
    const plain = compile();
    scenes[1].enter = { type: "wipe", duration: 2 };
    const { timeline, errors } = compile();
    assert.deepEqual(errors, []);
    const [a, b] = timeline.scenes;
    assert.equal(timeline.version, 1);
    assert.equal("effects" in timeline, false);
    assert.deepEqual(timeline.scenes.map(({ from, durationInFrames }) => [from, durationInFrames]), [[0, left], [left, right]]);
    assert.equal(timeline.totalFrames, plain.timeline.totalFrames);
    assert.deepEqual(a.transitionIn, { type: "fade", frames: 14, lead: 0, direction: "left" });
    assert.deepEqual(b.transitionOut, { type: "fade", frames: 18, tail: 0, direction: "left", nextOpaque: false });
    const lead = Math.floor(expected / 2), tail = Math.ceil(expected / 2);
    assert.deepEqual([a.transitionOut.frames, a.transitionOut.tail, b.transitionIn.frames, b.transitionIn.lead], [expected, tail, expected, lead]);
    assert.equal(a.from + a.durationInFrames + tail - expected, b.from - lead);
    scenes[1].exit = "cut";
    const { timeline: cut } = compile();
    assert.equal(cut.totalFrames, timeline.totalFrames);
    assert.deepEqual(cut.scenes[1].transitionOut, { type: "cut", frames: 0, tail: 0, direction: "left", nextOpaque: false });
  }
});

test("intent compiles paired visual metadata without changing default SFX or the rest of the cut", () => {
  const ex = example();
  const storyboard = { scenes: structuredClone(ex.storyboard.scenes.slice(0, 3)) };
  const script = { scenes: ex.script.scenes.slice(0, 3) };
  for (const sc of storyboard.scenes) {
    delete sc.enter;
    delete sc.exit;
  }
  const config = { ...ex.config, soundDirection: false, theme: { transition: "wipe", chapterTransition: "wipe" }, sfx: { transition: { wipe: "whoosh", through: "pop" } } };
  const compile = () => compileTimeline({ ...ex, config, storyboard, script, assets: ex.fetchedAssets });
  const before = compile();
  storyboard.scenes[0].transitionIntent = "chapter-break";
  assert.equal(JSON.stringify(compile().timeline), JSON.stringify(before.timeline));
  storyboard.scenes[1].transitionIntent = "evidence-drill";
  const after = compile();
  assert.deepEqual(before.errors, []);
  assert.deepEqual(after.errors, []);
  assert.ok(before.timeline.sfx.length > 0);
  for (const key of ["narration", "captions", "music", "sfx", "totalFrames"]) assert.deepEqual(after.timeline[key], before.timeline[key]);
  const [a, b, c] = after.timeline.scenes;
  assert.equal(a.transitionOut.intent, "evidence-drill");
  assert.equal(b.transitionIn.intent, "evidence-drill");
  assert.equal(a.transitionOut.frames, b.transitionIn.frames);
  assert.equal(a.transitionOut.tail + b.transitionIn.lead, b.transitionIn.frames);
  assert.deepEqual(b.transitionOut, before.timeline.scenes[1].transitionOut);
  assert.deepEqual(c, before.timeline.scenes[2]);
  assert.deepEqual(after.timeline.scenes.map(({ from, durationInFrames }) => [from, durationInFrames]), before.timeline.scenes.map(({ from, durationInFrames }) => [from, durationInFrames]));
});

test("the editorial example compiles its wipe only when opted in, without retiming scenes", () => {
  const root = join(ROOT, "examples", "editorial-documentary");
  const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  const config = read("onevideo.json");
  const input = { root, script: read("plan/script.json"), storyboard: read("plan/storyboard.json") };
  const after = compileTimeline({ ...input, config });
  const before = compileTimeline({ ...input, config: { ...config, theme: undefined } });
  assert.deepEqual(after.errors, []);
  assert.deepEqual(before.errors, []);
  const starts = ({ timeline }) => timeline.scenes.map(({ from, durationInFrames }) => [from, durationInFrames]);
  assert.deepEqual(starts(after), starts(before));
  assert.equal(after.timeline.scenes[1].transitionIn.type, "wipe");
  assert.equal(after.timeline.scenes[1].transitionIn.frames, 18);
  assert.equal(before.timeline.scenes[1].transitionIn.type, "fade");
});

test("transitionSfx: one sound for all, or a map by type with a * fallback; cuts stay silent", () => {
  assert.equal(transitionSfx("whoosh", "fade"), "whoosh");
  assert.equal(transitionSfx("whoosh", "cut"), null);
  assert.equal(transitionSfx({ whip: "whoosh", fade: null, "*": "tick" }, "whip"), "whoosh");
  assert.equal(transitionSfx({ whip: "whoosh", fade: null, "*": "tick" }, "fade"), null);
  assert.equal(transitionSfx({ whip: "whoosh", "*": "tick" }, "iris"), "tick");
  assert.equal(transitionSfx(null, "whip"), null);
});

test("compileTimeline: adjacent scenes share one overlap window; audio starts stay put", () => {
  const ex = example({ media: ["sfx/whoosh.wav", "sfx/pop.wav", "music/inspired.mp3"] });
  const { timeline, errors } = compileTimeline({ ...ex, assets: ex.fetchedAssets });
  assert.deepEqual(errors, []);
  const sc = timeline.scenes;
  assert.equal(sc[0].transitionIn.lead, 0, "the opening cannot start before frame 0");
  assert.equal(sc.at(-1).transitionOut.tail, 0, "the closing cannot run past the end");
  for (let i = 1; i < sc.length; i++) {
    const tin = sc[i].transitionIn, tout = sc[i - 1].transitionOut;
    assert.equal(tin.type, tout.type);
    assert.equal(tin.frames, tout.frames);
    assert.equal(tin.lead + tout.tail, tin.frames, `boundary ${sc[i - 1].id}→${sc[i].id} is one window`);
    assert.equal(tout.nextOpaque, sc[i].opaque);
  }
  const hook = ex.storyboard.scenes.findIndex((s) => s.enter === "cut");
  if (hook > 0) assert.equal(sc[hook].transitionIn.frames, 0);
  assert.ok(sc.every((s) => s.camera.move), "every scene has a camera");
  const whooshes = timeline.sfx.filter((s) => s.sound === "whoosh").length;
  assert.equal(whooshes, sc.slice(1).filter((s) => s.transitionIn.type !== "cut").length, "one transition sound per non-cut boundary");
  for (let i = 1; i < timeline.sfx.length; i++) assert.ok(timeline.sfx[i].at >= timeline.sfx[i - 1].at, "sfx sorted by time");
});

test("watermark: a string becomes the default badge; objects take a logo asset, icon and corner", () => {
  const ex = example();
  const run = (watermark) => compileTimeline({ ...ex, assets: ex.fetchedAssets, config: { ...ex.config, watermark } });
  assert.deepEqual(run("频道名").timeline.watermark, { text: "频道名", style: "badge", position: "top-right" });
  assert.equal(run(null).timeline.watermark, null);
  const logo = ex.fetchedAssets.items[0].id;
  const r = run({ text: "频道名", sub: "每周解读", logo, icon: "rocket", position: "bottom-left" });
  assert.deepEqual(r.errors, []);
  assert.equal(r.timeline.watermark.position, "bottom-left");
  assert.ok(r.timeline.assets[logo], "logo asset is shipped with the timeline");
  assert.ok(r.timeline.icons.rocket, "icon is inlined");
  const bad = run({ text: "x", logo: "nope", position: "middle" });
  assert.ok(bad.errors.some((e) => /unknown asset "nope"/.test(e)));
  assert.ok(bad.errors.some((e) => /position "middle"/.test(e)));
});

test("compiled word timings preserve the line text and fit its measured speech interval", () => {
  const text = "「SpaceX 上市，涨了 19%。」";
  const lines = [{ text, start: 0.25, end: 2.1 }, { text: "…", start: 2.1, end: 2.2 }];
  const scene = { id: "s", from: 99, lines };
  const [caption, punctuation] = compileCaptions([scene], {}, { fps: 30, place: () => {} }).items;
  assert.deepEqual([caption.start, caption.end], [3.55, 5.4]);
  assert.equal(caption.words.map(({ text }) => text).join(""), text);
  assert.equal(caption.words[0].startMs, 3550);
  assert.equal(caption.words.at(-1).endMs, 5400);
  assert.ok(caption.words.every(({ startMs, endMs }, i, words) =>
    Number.isInteger(startMs) && endMs > startMs && (i === 0 || startMs === words[i - 1].endMs)));
  assert.ok(caption.words[0].endMs - caption.words[0].startMs > caption.words[1].endMs - caption.words[1].startMs);
  assert.equal(punctuation.words, undefined);
});

test("karaoke pauses at measured clause breaks without altering the line interval", () => {
  const lines = [{ text: "One two, three four", start: 0.15, end: 2.7 }];
  const scene = { id: "speech", from: 30, lines };
  const [caption] = compileCaptions([scene], {}, {
    fps: 30,
    place: () => {},
    speechPauses: () => [[0, 0.2], [0.7, 0.8], [1.48, 1.74], [2.7, 3.1]],
  }).items;
  assert.deepEqual([caption.start, caption.end], [1.15, 3.7]);
  assert.equal(caption.words[0].startMs, 1200);
  assert.equal(caption.words[1].text, "two, ");
  assert.equal(caption.words[1].endMs, 2480);
  assert.equal(caption.words[2].startMs, 2740);
  assert.equal(caption.words.at(-1).endMs, 3700);
});

test("karaoke reserves a later measured pause for the later clause break", () => {
  const scene = { id: "speech", from: 0, lines: [{ text: "One two, six ten, red fox", start: 0, end: 1.8 }] };
  const [caption] = compileCaptions([scene], {}, {
    fps: 30,
    place: () => {},
    speechPauses: () => [[0.42, 0.52], [0.64, 1.45]],
  }).items;
  assert.deepEqual(caption.words.slice(1, 5).map(({ text, startMs, endMs }) => [text, startMs, endMs]), [
    ["two, ", 210, 420], ["six ", 520, 580], ["ten, ", 580, 640], ["red ", 1450, 1625],
  ]);
});

test("captions stay at the bottom over a dimmed or blurred backdrop", () => {
  assert.equal(mutedBackdrop({ dim: 0.82, blur: 6 }), true);
  assert.equal(mutedBackdrop({ dim: 0.6, blur: 0 }), false);
  assert.equal(mutedBackdrop(undefined), false);
  // A muted backdrop is skipped before any depth map is read (root is not even a real dir).
  const caps = [{ scene: "s", start: 0, end: 1 }];
  placeCaptions([{ id: "s", type: "compare", start: 0, backdrop: { asset: "a", dim: 0.82, blur: 6 } }], caps, { root: "/nonexistent", usedAssets: {}, fps: 30, width: 1920, height: 1080 });
  assert.equal(caps[0].top, undefined);
});

test("an overlay's aspects entry replaces its spot in that frame only", () => {
  const ex = example();
  const sb = structuredClone(ex.storyboard);
  sb.scenes[0].overlays = [{ type: "stamp", text: "史上最大", x: 0.7, y: 0.3, aspects: { "9:16": { y: 0.2 } } }];
  const at = (aspect) => compileTimeline({ ...ex, config: { ...ex.config, aspect }, storyboard: sb, assets: null }).timeline.scenes[0].overlays[0];
  const wide = at("16:9"), tall = at("9:16");
  assert.deepEqual([wide.x, wide.y, "aspects" in wide], [0.7, 0.3, false]);
  assert.deepEqual([tall.x, tall.y], [0.7, 0.2]);
});
