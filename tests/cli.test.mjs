import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, cpSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, estimatedTimings, example } from "./helpers.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { CUE_LEAD, phraseTime } from "../cli/lib/timeline/cues.mjs";
import { racePeriods } from "../cli/lib/timeline/events.mjs";
import { barRaceSwapDuration } from "../shared/bar-race.mjs";
import { viewAt } from "../shared/camera.mjs";
import { captionWindows } from "../shared/caption-timing.mjs";
import { mapViewAt, textEms } from "../shared/labels.mjs";
import { authoredCaptionBox } from "../shared/safe-layout.mjs";
import { bandDepth, bandFor, boxOnScreen, cameraAt, elementAt, elementGeometry, horizonAt, lampLevel, onScreen, ridgeDepth, ridgeTop, stageOf, stateAt, waveY } from "../shared/tableau.mjs";
import { resolveApiKey, viaApiBase, requireApiKey } from "../cli/lib/core/http.mjs";
import { reviewSubject } from "../cli/lib/core/state.mjs";
import { recordRender } from "../cli/lib/publish/renders.mjs";
import { fixPlan } from "../cli/lib/review/fixes.mjs";

const CLI = join(ROOT, "cli", "onevideo.mjs");
const ov = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, HOME: cwd, ONEVIDEO_WORKERS: "" } });
const json = (p) => JSON.parse(readFileSync(p, "utf8"));

test("depth preparation ignores an unused asset's missing LUT", (t) => {
  const { root } = example();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const asset = { id: "unused", kind: "image", file: "unused.jpg",
    lut: { file: "luts/missing.cube", license: "CC0", source: "test" } };
  mkdirSync(join(root, "plan"));
  writeFileSync(join(root, "onevideo.json"), "{}");
  writeFileSync(join(root, "plan", "assets.json"), JSON.stringify({ items: [asset] }));
  writeFileSync(join(root, "plan", "storyboard.json"), JSON.stringify({ scenes: [{ id: "title", type: "title", props: { title: "Title" } }] }));
  for (const file of ["unused.jpg", "unused.depth.png", "model.onnx"]) writeFileSync(join(root, "public", file), "");
  writeFileSync(join(root, "public", "unused.luma.json"), JSON.stringify({ w: 1, h: 1, frames: ["AA=="] }));
  const result = spawnSync(process.execPath, [CLI, "depth"], { cwd: root, encoding: "utf8",
    env: { ...process.env, ONEVIDEO_PY: process.execPath, ONEVIDEO_DEPTH_MODEL: join(root, "public", "model.onnx") } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /unused.depth.png \(exists/);
  const { errors } = compileTimeline({
    root, config: {}, assets: { items: [asset] }, script: { scenes: [{ id: "clip" }] },
    storyboard: { scenes: [{ id: "clip", type: "footage", props: { asset: asset.id } }] },
  });
  assert.deepEqual(errors, ['asset "unused": LUT public/luts/missing.cube: file missing']);
});

test("onevideo music reserves sounds from the directed cut, not muted credits cues", (t) => {
  const project = mkdtempSync(join(tmpdir(), "ov-music-reserve-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const config = { name: "reserve", title: "Reserve", pipeline: "data-explainer", style: "midnight-data", aspect: "16:9",
    soundDirection: true, music: { enabled: false } };
  const put = (path, value) => writeFileSync(join(project, path), JSON.stringify(value));
  mkdirSync(join(project, "plan"));
  put("onevideo.json", config);
  put("plan/script.json", { title: "Reserve", scenes: [{ id: "chapter" }, { id: "credits", beat: "credits" }] });
  put("plan/storyboard.json", { scenes: [
    { id: "chapter", type: "chapter", props: { title: "Intro" }, duration: 2, sfx: [{ sound: "tick" }] },
    { id: "credits", type: "sources", props: { auto: false }, duration: 2, sfx: [{ sound: "missing-credits-effect" }] },
  ] });
  put("plan/timings.json", { scenes: {} });
  const result = ov(project, "music");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(project, "public/sfx/tick.wav")));
  assert.equal(existsSync(join(project, "public/sfx/missing-credits-effect.wav")), false);

  put("onevideo.json", { ...config, soundDirection: false });
  const legacy = ov(project, "music");
  assert.equal(legacy.status, 1);
  assert.match(legacy.stderr, /unknown sfx "missing-credits-effect"/);
});

function exampleProject() {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "demo");
  const r = ov(ROOT, "init", dir, "--example", "spacex-ipo");
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

test("only new unstyled projects default to playful collage", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-playful-style-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, flags, expected] of [
    ["new", [], "playful-collage"],
    ["explicit", ["--style", "paper-documentary"], "paper-documentary"],
    ["example", ["--example", "field-journal"], "field-journal"],
  ]) {
    const run = ov(dir, "init", name, ...flags);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(json(join(dir, name, "onevideo.json")).style, expected);
  }
});

test("playful image treatments preserve authored framing and attribution metadata", () => {
  const items = ["own", "CC BY"].map((license, i) => ({ id: `photo-${i}`, kind: "image", file: `photo-${i}.jpg`, title: "Photo", license }));
  const storyboard = { scenes: items.map(({ id }) => ({ id, type: "media", props: { asset: id, portraitFit: "contain" }, duration: 2 })) };
  const script = { scenes: items.map(({ id }) => ({ id })) };
  const run = (style) => compileTimeline({ config: { style, aspect: "9:16" }, storyboard, script, assets: { items } });
  const { timeline, errors } = run("playful-collage");
  assert.deepEqual(errors, []);
  assert.ok(timeline.scenes.every((s) => s.props.collage && s.props.portraitFit === "contain"));
  assert.equal(timeline.assets["photo-0"].hideCredit, true);
  assert.equal(timeline.assets["photo-0"].credit, "Photo · own");
  assert.equal(timeline.assets["photo-1"].hideCredit, undefined);
  assert.equal(timeline.assets["photo-1"].credit, "Photo · CC BY");
  const legacy = run("paper-documentary").timeline;
  assert.equal(legacy.scenes[0].props.collage, undefined);
  assert.equal(legacy.assets["photo-0"].hideCredit, undefined);
});

test("Promo Demo keeps its URL readable after the short CTA narration", async () => {
  const dir = join(ROOT, "examples", "promo-demo");
  const config = json(join(dir, "onevideo.json"));
  const script = { scenes: [json(join(dir, "plan", "script.json")).scenes.at(-1)] };
  const storyboard = { scenes: [json(join(dir, "plan", "storyboard.json")).scenes.at(-1)] };
  const timings = await estimatedTimings(script, config);
  const { timeline, errors } = compileTimeline({ config, script, storyboard, timings });
  assert.deepEqual(errors, []);
  const [cta] = timeline.scenes;
  assert.equal(cta.type, "title");
  assert.equal(cta.lines[0].text, "打开链接就能看");
  const fadeStart = cta.duration - cta.transitionOut.frames / timeline.fps;
  assert.ok(fadeStart - cta.lines[0].end >= 1, "leave the URL readable after the spoken CTA");
});

test("Promo Demo holds the opening page close-up through the spoken page cue", async () => {
  const dir = join(ROOT, "examples", "promo-demo");
  const config = json(join(dir, "onevideo.json"));
  const [storyboard, script, assets] = ["storyboard", "script", "assets"].map((name) => json(join(dir, "plan", `${name}.json`)));
  for (const item of assets.items) {
    item.file = `assets/${item.id}.png`;
    item.rects = Object.fromEntries(Object.keys(item.capture.selectors).map((name) => [name, [0.1, 0.4, 0.8, 0.1]]));
  }
  const timings = await estimatedTimings(script, config);
  const cameraMove = 0.6;
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...config, aspect }, storyboard, script, assets, timings });
    assert.deepEqual(errors, []);
    const hook = timeline.scenes.find(({ id }) => id === "hook");
    const [closeUp, pullback] = hook.props.steps;
    assert.equal(closeUp.camera, "page");
    assert.equal(pullback.camera, "device");
    const settled = closeUp.t + cameraMove;
    const pageCue = phraseTime(hook.lines, "页面里");
    assert.ok(pageCue !== null && settled <= pageCue && pullback.t >= pageCue + 0.4, `${aspect}: stay close on the spoken page cue`);
    assert.ok(pullback.t - settled >= 1, `${aspect}: hold the settled close-up for at least one second`);
    assert.ok(pullback.t + cameraMove <= hook.duration, `${aspect}: restore the full phone before the next scene`);
  }
});

test("Promo Demo keeps the opening phone close-up clear of device labels without dropping narration captions", async () => {
  const dir = join(ROOT, "examples", "promo-demo");
  const base = json(join(dir, "onevideo.json"));
  const [storyboard, script, assets] = ["storyboard", "script", "assets"].map((name) => json(join(dir, "plan", `${name}.json`)));
  const hook = storyboard.scenes.find(({ id }) => id === "hook");
  const home = assets.items.find(({ id }) => id === hook.props.screens[0].asset);
  home.file = "assets/home.png";
  home.rects = { player: [0.1, 0.1, 0.8, 0.3] };
  const opening = { scenes: script.scenes.filter(({ id }) => id === hook.id) };
  const timings = await estimatedTimings(opening, base);
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, storyboard: { scenes: [hook] }, script: opening, assets: { items: [home] }, timings });
    assert.deepEqual(errors, []);
    const [scene] = timeline.scenes;
    assert.equal(scene.props.caption, undefined, `${aspect}: no device label over the page`);
    assert.ok(timeline.captions.enabled && scene.captions && phraseTime(scene.lines, "页面里") !== null);
  }
});

test("Promo Demo captures the detail page for the same card the storyboard taps", () => {
  const plan = join(ROOT, "examples", "promo-demo", "plan");
  const { props } = json(join(plan, "storyboard.json")).scenes.find((scene) => scene.id === "open");
  const { items } = json(join(plan, "assets.json"));
  const capture = (id) => items.find((item) => item.id === props.screens.find((screen) => screen.id === id).asset).capture;
  const tap = props.steps.find((step) => step.tap);
  const detail = props.steps.find((step) => step.screen);
  const home = capture(props.screens[0].id);
  const result = capture(detail.screen);
  const tappedSelector = home.selectors[tap.tap];
  assert.ok(tappedSelector);
  assert.match(tappedSelector, /:not\(\[aria-current\]\)/);
  assert.equal(result.url, home.url);
  assert.deepEqual(result.click, [tappedSelector]);
});

test("Promo Demo opens the detail before the narrator describes the summary and downloads", async () => {
  const dir = join(ROOT, "examples", "promo-demo");
  const config = json(join(dir, "onevideo.json"));
  const [storyboard, script, assets] = ["storyboard", "script", "assets"].map((name) => json(join(dir, "plan", `${name}.json`)));
  for (const item of assets.items) {
    item.file = `assets/${item.id}.png`;
    item.rects = Object.fromEntries(Object.keys(item.capture.selectors).map((name) => [name, [0.1, 0.4, 0.8, 0.1]]));
  }
  const timings = await estimatedTimings(script, config);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...config, aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const { props, lines } = timeline.scenes.find((scene) => scene.id === "open");
    const [tap, detail] = props.steps;
    assert.ok(tap.tap && detail.screen === "detail" && detail.focus);
    assert.ok(tap.t < detail.t && detail.t - tap.t <= 0.3, aspect + ": the card tap directly opens the detail");
    const summary = phraseTime(lines, "简介"), download = phraseTime(lines, "下载");
    assert.ok(summary !== null && detail.t + 0.4 <= summary, aspect + ": finish switching pages before the summary is spoken");
    assert.ok(download !== null && detail.t + 0.8 <= download, aspect + ": settle the close-up before the download is spoken");
  }
});

test("Promo Demo shows the player after tapping the same chapter it captures", async () => {
  const dir = join(ROOT, "examples", "promo-demo");
  const config = json(join(dir, "onevideo.json"));
  const [storyboard, script, assets] = ["storyboard", "script", "assets"].map((name) => json(join(dir, "plan", `${name}.json`)));
  const { screens, steps } = storyboard.scenes.find(({ id }) => id === "chapters").props;
  const [tap, jump] = steps;
  const capture = (screen) => assets.items.find(({ id }) => id === screen.asset).capture;
  const before = capture(screens[0]), after = capture(screens.find(({ id }) => id === jump.screen));
  const chapter = before.selectors[tap.tap];
  assert.match(chapter, /^\.chapters button\[data-i="[1-9]\d*"\]$/);
  assert.equal(after.url, before.url);
  assert.deepEqual(after.click, [...before.click, chapter]);
  assert.equal(after.selectors.activeChapter, chapter + '[aria-current="true"]');
  assert.equal(after.selectors.player, before.selectors.player);
  assert.equal(tap.expand, undefined);
  for (const item of assets.items) {
    item.file = `assets/${item.id}.png`;
    item.rects = Object.fromEntries(Object.keys(item.capture.selectors).map((name) => [name, [0.1, 0.4, 0.8, 0.1]]));
  }
  const timings = await estimatedTimings(script, config);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...config, aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const scene = timeline.scenes.find(({ id }) => id === "chapters");
    const [tapped, switched] = scene.props.steps;
    const detail = timeline.scenes.find(({ id }) => id === "open").props.steps.at(-1);
    assert.equal(tapped.camera, "result", `${aspect}: do not pull back before tapping the chapter`);
    assert.deepEqual(tapped.focus, detail.focus, `${aspect}: keep the detail close-up through the tap`);
    assert.ok(tapped.t < switched.t && switched.t - tapped.t <= 0.3, `${aspect}: switch the player promptly after tapping`);
    assert.ok(switched.t < phraseTime(scene.lines, "跳过去"), `${aspect}: show the seek as it is narrated`);
    assert.ok(scene.duration - switched.t >= 1, `${aspect}: hold the new player time long enough to read`);
  }
});

test("Keeper holds the opening title before fading it out for the lighthouse reveal", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { cues, props } = timeline.scenes.find((scene) => scene.id === "hook");
    const title = props.elements.find(({ id }) => id === "title");
    const [fadeOut] = title.to;
    assert.equal(fadeOut.t, cues.night);
    assert.ok(fadeOut.t - (title.t + title.fade) >= 1, `${aspect}: hold the title at full opacity for at least one second`);
    assert.ok(elementAt(title, cues.one).opacity < 0.01, `${aspect}: clear the title for the lighthouse reveal`);
  }
});

test("Keeper's opening lamp is fully lit when the narrator mentions it", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { cues, lines, props } = timeline.scenes.find(({ id }) => id === "hook");
    const lamp = props.elements.find(({ id }) => id === "lh");
    const mention = phraseTime(lines, "只亮一盏灯");
    assert.ok(mention !== null);
    assert.equal(elementAt(lamp, cues.night).lit, 0, `${aspect}: keep the lamp dark before its reveal`);
    const frameTime = Math.floor(mention * timeline.fps) / timeline.fps;
    assert.equal(lampLevel(elementAt(lamp, frameTime).lit, frameTime), 1,
      `${aspect}: show a fully lit lamp on the spoken phrase`);
  }
});

test("Keeper frames the lantern-carrying keeper above his first caption", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { fps, width: W, height: H } = timeline;
    const { id, start, props } = timeline.scenes.find((s) => s.id === "keeper");
    const figure = props.elements.find((el) => el.id === id);
    const [intro] = captionWindows(timeline.captions.items.filter((item) => item.scene === id));
    assert.ok(timeline.captions.enabled && intro?.item.text.startsWith("守塔的老人"));
    const portrait = aspect === "9:16", u = Math.min(W, H) / 1080;
    const [, , , plateHeight] = authoredCaptionBox(intro.item.text, 0, W, H, portrait);
    const captionTop = 1 - (portrait ? 300 : 46) * u / H - plateHeight;
    const { kx } = stageOf(W, H);
    for (let f = Math.ceil(intro.start * fps); f < intro.end * fps; f++) {
      const t = f / fps - start;
      const { depth, box } = elementGeometry(stateAt(figure, props.elements, t), { W, H });
      const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
      assert.ok(left >= 0.01 && right <= 0.99 && top >= 0.01, `${aspect} ${t.toFixed(2)}s: keep the keeper in frame`);
      assert.ok(bottom <= captionTop - 0.01, `${aspect} ${t.toFixed(2)}s: keep his feet above the caption`);
    }
  }
});

test("Keeper shows the lantern-lit boat throughout the line about finding its way home", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { fps, width: W, height: H } = timeline;
    const { start, lines, props } = timeline.scenes.find(({ id }) => id === "keeper");
    const boat = props.elements.find(({ id }) => id === "far");
    const sea = props.elements.find(({ type }) => type === "sea");
    const home = captionWindows(timeline.captions.items.filter(({ scene }) => scene === "keeper"))
      .find(({ item }) => item.text.includes("就能找到回家的路"));
    const mention = phraseTime(lines, "就能找到回家的路");
    assert.ok(home && mention !== null);
    const portrait = aspect === "9:16", u = Math.min(W, H) / 1080;
    const [, , , plateHeight] = authoredCaptionBox(home.item.text, 0, W, H, portrait);
    const captionTop = 1 - (portrait ? 300 : 46) * u / H - plateHeight;
    const { kx } = stageOf(W, H);
    for (let f = Math.ceil((start + mention) * fps); f < home.end * fps; f++) {
      const t = f / fps - start;
      const state = stateAt(boat, props.elements, t);
      const horizon = horizonAt(props.elements, t);
      state.y = waveY(bandFor(state.depth), state.x, t, elementAt(sea, t).swell, horizon);
      const { depth, box } = elementGeometry(state, { W, H, horizon });
      const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
      assert.ok(state.shown && state.enter >= 0.9 && state.lantern > 0, `${aspect}: show the lit boat`);
      assert.ok(left >= 0.05 && right <= 0.95 && top >= 0.05 && bottom <= captionTop - 0.01,
        `${aspect} ${t.toFixed(2)}s: keep the boat fully in frame above the caption`);
    }
  }
});

test("Keeper finishes looking up at the stars by the narrated star cue", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { start, lines, props: { camera, elements } } = timeline.scenes.find(({ id }) => id === "voyage");
    const mention = phraseTime(lines, "最远的那颗星");
    assert.ok(mention !== null);
    const { fps } = timeline;
    const stars = elements.find(({ id }) => id === "stars");
    for (let f = Math.floor((start + mention) * fps); f < (start + lines.at(-1).end) * fps; f++) {
      const t = f / fps - start;
      const [, horizon] = onScreen(cameraAt(camera, t), bandDepth(0), [0.5, horizonAt(elements, t)]);
      assert.ok(horizon >= 0.85 && elementAt(stars, t).density >= 1.59,
        `${aspect} ${t.toFixed(2)}s: hold the expanded star field through the narrated reveal`);
    }
  }
});

test("Keeper fits its closing production credit on one line in both aspects", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { width, height } = timeline;
    const { props: { subtitle } } = timeline.scenes.find(({ id }) => id === "credits");
    const portrait = aspect === "9:16", u = Math.min(width, height) / 1080;
    const subtitleWidth = textEms(subtitle, 0.62) * (portrait ? 42 : 38) * u;
    const room = 0.85 * (width - 2 * (portrait ? 64 : 96) * u);
    assert.match(subtitle, /^OneVideo · .*绘制.*配乐$/);
    assert.ok(subtitleWidth <= room, `${aspect}: keep the production credit on one line`);
  }
});

test("Keeper shows the boat reaching the visible shore before the lamp reveal", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { lines, props } = timeline.scenes.find(({ id }) => id === "home");
    const line = lines.find(({ text }) => text.includes("靠了岸"));
    const shore = phraseTime(lines, "靠了岸");
    assert.ok(line && shore !== null);
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const state = (id, t) => stateAt(props.elements.find((el) => el.id === id), props.elements, t);
    const gaps = [0.6, shore, line.end - 0.05].map((t) => {
      const cam = cameraAt(props.camera, t);
      const cliff = state("cliff", t);
      const [shoreX] = onScreen(cam, cliff.depth, [cliff.x, cliff.y], kx);
      const { depth, box } = elementGeometry(state("boat", t), { ...frame, horizon: horizonAt(props.elements, t) });
      const [left, top, right, bottom] = boxOnScreen(cam, depth, box, kx);
      assert.ok(shoreX >= 0.08 && left > shoreX && right <= 0.95 && top >= 0 && bottom <= 1, `${aspect} at ${t}: keep the boat and shore in frame`);
      return left - shoreX;
    });
    assert.ok(gaps[0] - gaps[2] >= 0.035 && gaps[2] < 0.27, `${aspect}: move the boat close to shore before the line ends`);
  }
});

test("Keeper's sun clears the sea during the narrated dawn landing", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const { lines, props: { camera, elements } } = timeline.scenes.find(({ id }) => id === "home");
    const landing = lines.find(({ text }) => text.includes("小船靠了岸"));
    assert.ok(landing, `${aspect}: find the narrated landing`);
    const sun = elements.find(({ id }) => id === "sun");
    const sunriseAt = (t) => {
      const cam = cameraAt(camera, t);
      const { depth, box } = elementGeometry(stateAt(sun, elements, t), frame);
      return {
        disk: boxOnScreen(cam, depth, box, kx),
        sea: onScreen(cam, bandDepth(0), [0.5, horizonAt(elements, t)], kx)[1],
      };
    };
    const opening = sunriseAt(0);
    assert.ok(opening.disk[1] >= opening.sea, `${aspect}: start with the sun below the sea line`);
    for (let i = 0; i <= Math.floor(timeline.fps * 0.4); i++) {
      const { disk: [left, , right, bottom], sea } = sunriseAt(landing.end - i / timeline.fps);
      assert.ok(left >= 0.03 && right <= 0.97 && bottom < sea,
        `${aspect}: show the full sun above the sea before the landing line ends`);
    }
  }
});

test("Keeper has the new lighthouse lamp framed when the narration reveals it", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const frame = { W: timeline.width, H: timeline.height };
    const { lines, cues, props } = timeline.scenes.find((scene) => scene.id === "home");
    const reveal = phraseTime(lines, "多了一盏灯");
    assert.ok(reveal !== null);
    const lamp = props.elements.find((el) => el.id === "lamp2");
    assert.equal(lamp.t, cues.more);
    const closeUp = props.camera.find(({ cue }) => cue === "after");
    const pullback = props.camera.find(({ cue }) => cue === "hung");
    const settled = Math.max(lamp.t + lamp.fade, closeUp.t + closeUp.dur);
    assert.ok(settled <= reveal && reveal < pullback.t, `${aspect}: show the lit lamp in the settled close-up on cue`);
    assert.ok(pullback.t - settled >= 1, `${aspect}: hold the fully lit close-up for at least one second`);
    const tower = props.elements.find(({ id }) => id === "lh");
    const lh = stateAt(tower, props.elements, reveal);
    const lampBody = elementGeometry(stateAt(lamp, props.elements, reveal), frame);
    const { anchors: { gallery } } = elementGeometry(lh, frame);
    const { W: stageWidth } = stageOf(frame.W, frame.H);
    const galleryHalf = 0.2 * 0.66 * 0.7 * lh.h * frame.H / stageWidth;
    const windowHalf = 0.2 * 0.66 * 0.78 / 2 * lh.h * frame.H / stageWidth;
    assert.ok(lampBody.depth === lh.depth && props.elements.indexOf(lamp) > props.elements.indexOf(tower), `${aspect}: draw the lamp on the gallery layer in front of the tower`);
    assert.ok(lampBody.anchors.base[0] > gallery[0] + windowHalf && lampBody.box[2] <= gallery[0] + galleryHalf, `${aspect}: fit the lamp base on the gallery beside the main window`);
    assert.ok(Math.abs(lampBody.anchors.base[1] - (gallery[1] - 0.025 * lh.h)) <= 0.001, `${aspect}: seat the lamp on the gallery surface`);
    for (const t of [reveal, reveal + 0.45]) {
      const { depth, box } = elementGeometry(stateAt(lamp, props.elements, t), frame);
      const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, stageOf(frame.W, frame.H).kx);
      assert.ok(left >= 0.15 && right <= 0.85 && top >= 0.1 && bottom <= 0.5, `${aspect} at ${t}: keep the lamp near the center, got ${[left, top, right, bottom]}`);
    }
  }
});

test("Keeper keeps the boat above the captions before the storm cuts to the lighthouse", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { fps, width: W, height: H } = timeline;
    const { start, cues, props } = timeline.scenes.find(({ id }) => id === "storm");
    const boat = props.elements.find(({ id }) => id === "boat");
    const sea = props.elements.find(({ type }) => type === "sea");
    const windows = captionWindows(timeline.captions.items.filter(({ scene }) => scene === "storm"))
      .filter((window) => window.start < start + cues.night);
    assert.ok(windows.length > 0);
    const portrait = aspect === "9:16", u = Math.min(W, H) / 1080;
    const { kx } = stageOf(W, H);
    for (const { item, start: from, end } of windows) {
      const [, , , plateHeight] = authoredCaptionBox(item.text, 0, W, H, portrait);
      const captionTop = 1 - (portrait ? 300 : 46) * u / H - plateHeight;
      for (let f = Math.ceil(from * fps); f < Math.min(end, start + cues.night) * fps; f++) {
        const t = f / fps - start;
        const state = stateAt(boat, props.elements, t);
        const horizon = horizonAt(props.elements, t);
        state.y ??= waveY(bandFor(state.depth), state.x, t, elementAt(sea, t).swell, horizon);
        const { depth, box } = elementGeometry(state, { W, H, horizon });
        const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
        assert.ok(left >= 0 && right <= 1 && top >= 0 && bottom <= captionTop - 0.01, `${aspect} ${t.toFixed(2)}s: keep the boat in frame above the caption`);
      }
    }
  }
});

test("Keeper's lighthouse is dark when the narrator says the lamp went out", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const storm = timeline.scenes.find(({ id }) => id === "storm");
    const lamp = storm.props.elements.find(({ id }) => id === "lh");
    const outage = phraseTime(storm.lines, "灭了");
    assert.ok(outage !== null);
    const { fps } = timeline;
    assert.ok(elementAt(lamp, storm.cues.dark - 1 / fps).lit >= 0.8, `${aspect}: keep the lamp flickering before the outage`);
    for (let frame = Math.floor(outage * fps); frame < storm.duration * fps; frame++) {
      assert.equal(elementAt(lamp, frame / fps).lit, 0, `${aspect}: keep the lamp and its beam off from the spoken outage`);
    }
  }
});

test("Keeper stands on the lighthouse gallery while lighting the coat", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { width, height } = timeline;
    const { props: { elements }, cues } = timeline.scenes.find(({ id }) => id === "fire");
    const t = cues.burn + 1.6;
    const towerIdx = elements.findIndex(({ id }) => id === "lh");
    const keeperIdx = elements.findIndex(({ id }) => id === "keeper");
    const tower = elementAt(elements[towerIdx], t);
    const keeper = elementAt(elements[keeperIdx], t);
    const { W } = stageOf(width, height);
    const [, galleryY] = elementGeometry(tower, { W: width, H: height }).anchors.gallery;
    const ledgeHalf = tower.h * height / W * 0.2 * 0.66 * 0.7;
    const footReach = 0.09 * keeper.size * Math.min(W, height) / W;
    assert.ok(Math.abs(keeper.y - (galleryY - 0.025 * tower.h)) <= 0.001, `${aspect}: feet at the gallery surface`);
    assert.ok(Math.abs(keeper.x - tower.x) + footReach <= ledgeHalf, `${aspect}: both feet supported by the gallery`);
    assert.ok(keeper.depth === tower.depth && keeperIdx > towerIdx, `${aspect}: don't hide the keeper behind the tower`);
  }
});

test("Keeper lights the coat beside the keeper, not on the far side of the lighthouse", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { props, cues } = timeline.scenes.find((scene) => scene.id === "fire");
    const t = cues.burn + 1.6;
    const state = (id) => stateAt(props.elements.find((el) => el.id === id), props.elements, t);
    const keeper = state("keeper"), blaze = state("blaze"), tower = state("lh");
    assert.equal(blaze.intensity, 1);
    assert.equal(blaze.y, keeper.y);
    assert.equal(blaze.depth, keeper.depth);
    assert.ok(blaze.x > tower.x && Math.abs(blaze.x - keeper.x) < 0.01, `${aspect}: stage the fire next to the keeper`);
  }
});

test("Keeper keeps the lighthouse beam's source and the sea in frame together", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { width: W, height: H, fps } = timeline;
    const { props: { camera, elements }, start, lines } = timeline.scenes.find(({ id }) => id === "fire");
    const lighthouse = elements.find(({ id }) => id === "lh");
    const { kx } = stageOf(W, H);
    const phrase = "照到了海上";
    const from = phraseTime(lines, phrase), line = lines.find(({ text }) => text.includes(phrase));
    assert.ok(from !== null && line && from < line.end);
    for (let frame = Math.ceil((start + from) * fps); frame < (start + line.end) * fps; frame++) {
      const t = frame / fps - start;
      const tower = stateAt(lighthouse, elements, t);
      const { depth, anchors } = elementGeometry(tower, { W, H });
      const cam = cameraAt(camera, t);
      const [x, y] = onScreen(cam, depth, anchors.lamp, kx);
      const [, horizon] = onScreen(cam, bandDepth(0), [0.5, horizonAt(elements, t)], kx);
      assert.ok(tower.beam >= 0.9 && tower.lit >= 0.7, `${aspect}: the beam is lit as it reaches the sea`);
      assert.ok(x >= 0.1 && x <= 0.45 && y >= 0.1 && y <= 0.5, `${aspect}: keep the beam's source in view with room to the right`);
      assert.ok(horizon >= 0.45 && horizon <= 0.88, `${aspect}: keep the sea in view beneath the beam`);
    }
  }
});

test("Keeper shows the storm boat throughout its narrated reaction", async () => {
  const dir = join(ROOT, "examples", "keeper");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { fps, width: W, height: H } = timeline;
    const { start, props } = timeline.scenes.find(({ id }) => id === "fire");
    const boat = props.elements.find(({ id }) => id === "boat");
    const sea = props.elements.find(({ type }) => type === "sea");
    const reaction = captionWindows(timeline.captions.items.filter(({ scene }) => scene === "fire"))
      .find(({ item }) => item.text.includes("看见了"));
    assert.ok(reaction);
    const portrait = aspect === "9:16", u = Math.min(W, H) / 1080;
    const [, , , plateHeight] = authoredCaptionBox(reaction.item.text, 0, W, H, portrait);
    const captionTop = 1 - (portrait ? 300 : 46) * u / H - plateHeight;
    const { kx } = stageOf(W, H);
    for (let f = Math.ceil(reaction.start * fps); f < reaction.end * fps; f++) {
      const t = f / fps - start;
      const state = stateAt(boat, props.elements, t);
      const horizon = horizonAt(props.elements, t);
      state.y ??= waveY(bandFor(state.depth), state.x, t, elementAt(sea, t).swell, horizon);
      const { depth, box } = elementGeometry(state, { W, H, horizon });
      const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
      assert.ok(left >= 0.05 && right <= 0.95 && top >= 0.05 && bottom <= captionTop - 0.01, `${aspect} ${t.toFixed(2)}s: keep the boat in frame above the caption`);
    }
  }
});

test("SpaceX IPO holds the opening ticker fully visible on cue before the question", () => {
  const { config, script, storyboard, fetchedAssets: assets, timings } = example();
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...config, aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const { lines, overlays } = timeline.scenes.find(({ id }) => id === "hook");
    const [ticker, question] = overlays;
    assert.equal(ticker.text, "交易代码 SPCX");
    assert.equal(ticker.style, "rise");
    const said = phraseTime(lines, "代码SPCX");
    const settled = ticker.t + 0.4;
    const fade = ticker.end - 0.3;
    assert.ok(said !== null && settled <= said && said < fade, `${aspect}: show the full ticker on its spoken cue`);
    assert.ok(fade - settled >= 1, `${aspect}: hold the full ticker for at least one second`);
    assert.ok(ticker.end <= question.t, `${aspect}: clear the ticker for the opening question`);
  }
});

test("SpaceX IPO lands chart details on their narration in both aspects", async () => {
  const { config: base, script, storyboard, fetchedAssets: assets } = example();
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, assets, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const scene = (id) => timeline.scenes.find((s) => s.id === id);
    const landsOn = (sc, cue, phrase) => {
      const said = phraseTime(sc.lines, phrase);
      const time = sc.cues[cue];
      assert.ok(said !== null && Math.abs(time - (said - CUE_LEAD)) < 0.05, `${aspect} ${sc.id}: cue ${phrase} with the narration`);
      return time;
    };
    const ipo = scene("ipo");
    const proceeds = ipo.props.cards.find((c) => c.value === 85.7e9);
    const record = landsOn(ipo, proceeds.noteCue, "史上");
    assert.ok(record > ipo.cues[proceeds.cue] + 1, "do not reveal the record with the proceeds");
    const race = scene("race");
    const ntt = landsOn(race, race.props.series.find((s) => s.name === "NTT").cue, "1187亿");
    const spacex = landsOn(race, race.props.series.find((s) => s.name === "SpaceX").cue, "SpaceX");
    const [, nextPeriod, , lastPeriod] = racePeriods(race);
    assert.ok(ntt < nextPeriod && spacex > lastPeriod, "highlight each bar while its narrated period is on screen");
    landsOn(race, race.props.periodCues.at(-1), "苹果");
    const appleFirst = phraseTime(race.lines, "排在第一");
    const appleAmount = phraseTime(race.lines, "5.1万亿");
    const lastSwap = barRaceSwapDuration(race.duration - lastPeriod, race.props.maxSwapDuration);
    assert.ok(appleFirst !== null && lastPeriod + lastSwap <= appleFirst, `${aspect}: settle on the 2026 ranking before the narrator names Apple as first`);
    assert.ok(appleAmount !== null && lastPeriod + lastSwap <= appleAmount, `${aspect}: show Apple's final market cap, not an interpolated amount, when it is spoken`);
    const revenue = scene("revenue");
    const total = landsOn(revenue, revenue.props.total?.cue, "187亿");
    assert.equal(revenue.props.segments.reduce((sum, s) => sum + s.value, 0), 18.7e9);
    assert.ok(total < revenue.cues[revenue.props.segments[0].cue], "show the total before breaking it down");
    const profit = scene("profit");
    const ai = landsOn(profit, profit.props.right.itemCues?.[0], "AI业务是主要拖累");
    assert.ok(ai > profit.cues[profit.props.right.cue] + 1, "show the reason separately from the loss");
  }
});

test("SpaceX IPO keeps the xAI valuation labeled after the IPO point arrives", async () => {
  const { config: base, script, storyboard, fetchedAssets: assets } = example();
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, assets, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const scene = timeline.scenes.find(({ id }) => id === "valuation");
    const { annotations, series, pointCues } = scene.props;
    const i = series[0].points.findIndex(([date]) => date === "2026.02");
    assert.ok(i >= 0 && i < series[0].points.length - 1);
    const [date, value] = series[0].points[i];
    const note = annotations.find(({ x }) => x === date);
    assert.equal(note.cue, pointCues[i]);
    assert.ok(note.label.includes("xAI") && note.label.includes(`${value / 1e12}万亿`));
    assert.ok(scene.cues[note.cue] < scene.cues[pointCues.at(-1)]);
  }
});

test("SpaceX IPO lays out its narrated closing quote by clause in both aspects", async () => {
  const { config: base, script, storyboard, fetchedAssets: assets } = example();
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, assets, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { props, captions } = timeline.scenes.find(({ id }) => id === "landing");
    const clauses = props.text.split("\n");
    const narration = script.scenes.find(({ id }) => id === "landing").narration;
    assert.deepEqual(clauses, narration.match(/[^，。]+[，。]/g));
    assert.ok(clauses.length > 1 && !captions, `${aspect}: the quote still replaces its duplicate narration captions`);
    const portrait = aspect === "9:16";
    const u = Math.min(timeline.width, timeline.height) / 1080;
    const width = (timeline.width - 2 * (portrait ? 64 : 96) * u) * 0.86;
    assert.ok(clauses.every((clause) => textEms(clause) * (portrait ? 58 : 64) * u <= width),
      `${aspect}: fit each authored clause on one line`);
  }
});

test("Graphics Demo settles the equator distance on its spoken cue in both aspects", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const timings = await estimatedTimings(script, base);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...base, aspect }, script, storyboard, timings });
    assert.deepEqual(errors, []);
    const { lines, overlays } = timeline.scenes.find(({ id }) => id === "earth");
    const distance = overlays.find(({ text }) => text === "≈ 4 万公里 / 圈");
    const laps = overlays.find(({ text }) => text === "× 7.5");
    assert.equal(distance.style, "rise");
    const said = phraseTime(lines, "4万公里");
    const settled = distance.t + 0.4;
    const fade = distance.end - 0.3;
    assert.ok(said !== null && settled <= said && said < fade, aspect + ": show the full distance on its spoken cue");
    assert.ok(fade - settled >= 1, aspect + ": hold the full distance for at least one second");
    assert.ok(distance.end <= laps.t, aspect + ": clear the distance for the lap count");
  }
});

test("Graphics Demo clears the Earth lap count before the distance comparison enters", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const timings = await estimatedTimings(script, base);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...base, aspect }, script, storyboard, timings });
    assert.deepEqual(errors, []);
    const earth = timeline.scenes.find(({ id }) => id === "earth");
    const distance = timeline.scenes.find(({ id }) => id === "distance");
    const laps = earth.overlays.find(({ text }) => text === "× 7.5");
    const line = earth.lines.find(({ text }) => text.includes("7.5圈"));
    assert.ok(line, `${aspect}: find the spoken lap count`);
    const entrance = laps.t + 0.22;
    const fade = laps.end - 0.3;
    assert.ok(fade - entrance >= 1 && line.end <= fade, `${aspect}: keep the lap count readable through the line`);
    const comparisonEnters = distance.start - distance.transitionIn.lead / timeline.fps;
    assert.ok(earth.start + laps.end <= comparisonEnters, `${aspect}: clear the lap count before the comparison overlaps it`);
  }
});

test("Graphics Demo keeps its Earth globe in frame and clear of narration captions", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const timings = await estimatedTimings(script, base);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...base, aspect }, script, storyboard, timings });
    assert.deepEqual(errors, []);
    const { width, height, fps } = timeline;
    const { id, props, shots, start, cues, duration, captions } = timeline.scenes.find(({ id }) => id === "earth");
    const items = timeline.captions.items.filter(({ scene }) => scene === id);
    assert.ok(captions && timeline.captions.enabled && items.length > 0);
    const portrait = aspect === "9:16", u = Math.min(width, height) / 1080;
    const starts = props.views.map((view, i) => i === 0 ? 0 : cues[view.cue]);
    const windows = captionWindows(items);
    for (let f = 0; f < duration * fps; f++) {
      const t = f / fps;
      const map = mapViewAt(props.views, starts, t, props.fly ?? 1.6);
      const shot = viewAt(shots, t);
      const r = Math.min(width, height) * 0.42 * map.zoom * shot.zoom + u * shot.zoom;
      const x = width * (0.5 + (0.5 - shot.x) * shot.zoom);
      const y = height * (0.5 + (0.5 - shot.y) * shot.zoom);
      assert.ok(Math.min(x - r, width - x - r, y - r, height - y - r) >= 24 * u, `${aspect} ${t.toFixed(2)}s: fit the entire Earth disk`);
      const window = windows.find(({ start: from, end }) => from <= start + t && start + t < end);
      if (window) {
        const [, , , plateHeight] = authoredCaptionBox(window.item.text, 0, width, height, portrait);
        const captionTop = height - (portrait ? 300 : 46) * u - plateHeight * height;
        assert.ok(captionTop - (y + r) >= 16 * u, `${aspect} ${t.toFixed(2)}s: keep the globe above the caption`);
      }
    }
  }
});

test("Graphics Demo frames the Sun distance without crossing the source or hugging the edge", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const timings = await estimatedTimings(script, base);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...base, aspect }, script, storyboard, timings });
    assert.deepEqual(errors, []);
    const { width, height } = timeline;
    const scene = timeline.scenes.find(({ id }) => id === "distance");
    assert.equal(scene.type, "scale-compare");
    const { t, ease } = scene.shots.at(-1);
    const view = viewAt(scene.shots, t + ease);
    const portrait = aspect === "9:16", u = Math.min(width, height) / 1080;
    const pad = (portrait ? 64 : 96) * u;
    const radius = portrait ? ((width - 2 * pad) * 0.58 - 80 * u) / 2 : height * 0.33;
    const cx = (portrait ? pad + radius : width * 0.4);
    const cy = height * (portrait ? 0.62 : 0.74) - radius;
    const x = width / 2 + (cx - view.x * width) * view.zoom;
    const y = height / 2 + (cy - view.y * height) * view.zoom;
    const r = radius * view.zoom;
    if (portrait) {
      assert.ok(x - r >= pad / 2, "leave a margin left of the largest circle");
    } else {
      const sourceRight = pad + textEms(scene.header.subtitle, 0.55) * 25 * u;
      const sourceBottom = 158 * u;
      const sourceToCenter = Math.hypot(Math.max(0, x - sourceRight), Math.max(0, y - sourceBottom));
      assert.ok(sourceToCenter - r >= 12 * u, "leave clearance between the Sun circle and source attribution");
    }
    assert.ok(scene.duration - t - ease >= 1, aspect + ": hold the settled chart long enough to read");
  }
});

test("Graphics Demo keeps its final light-travel comparison compact in portrait", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const config = { ...json(join(dir, "onevideo.json")), aspect: "9:16" };
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
  assert.deepEqual(errors, []);
  const { props } = timeline.scenes.find((scene) => scene.id === "travel");
  const { focus } = props.path.at(-1);
  assert.deepEqual(focus, ["moon", "sun", "bar-moon", "bar-sun"]);
  const widths = props.items.filter(({ id }) => focus.includes(id)).map(({ x, w = 520 }) => [x - w / 2, x + w / 2]);
  const span = Math.max(...widths.map(([, right]) => right)) - Math.min(...widths.map(([left]) => left));
  assert.ok(span <= 1350, "the portrait pullback should not shrink the comparison across a wide gap");
});

test("Graphics Demo starts the Moon card early enough to read before the Sun move", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const timings = await estimatedTimings(script, base);
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...base, aspect }, script, storyboard, timings });
    assert.deepEqual(errors, []);
    const { props, lines } = timeline.scenes.find(({ id }) => id === "travel");
    const moon = props.items.find(({ id }) => id === "moon");
    const [opening, sun] = props.path;
    assert.equal(opening.focus, moon.id);
    assert.equal(moon.value, 1.3);
    assert.equal(moon.t, 0, aspect + ": start counting as soon as the Moon close-up opens");
    const settled = moon.t + 1.1;
    const said = phraseTime(lines, "1.3秒");
    assert.ok(said !== null && settled <= said && said < sun.t, aspect + ": show the settled card on its spoken cue");
    assert.ok(Math.ceil(sun.t * timeline.fps) - Math.ceil(settled * timeline.fps) >= timeline.fps,
      aspect + ": hold the fully counted card in close-up for at least one second of frames");
  }
});

test("Graphics Demo keeps the seconds conversion above the cards during the pullback", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { props, cues, duration, overlays } = timeline.scenes.find((scene) => scene.id === "travel");
    const sun = props.path.find(({ focus }) => focus === "sun");
    const sunCard = props.items.find(({ id }) => id === "sun");
    const pullback = props.path.at(-1);
    const readable = Math.max(sun.t + sun.fly, sunCard.t + 1.1);
    assert.ok(pullback.t - readable >= 1, aspect + ": hold the sharp, fully counted 499-second card for at least one second");
    assert.ok(duration - (pullback.t + pullback.fly) >= 0.6, aspect + ": leave time to read the full comparison");
    const barsSettled = Math.max(...props.items.filter(({ type }) => type === "bar").map(({ t }) => t + 1.1));
    assert.ok(duration - barsSettled >= 0.5, aspect + ": let the bars settle on the same values as the cards before the scene turns");
    const conversion = overlays.find(({ text }) => text === "= 8 分 19 秒");
    assert.equal(conversion.t, cues.wait);
    assert.ok(conversion.t < pullback.t && conversion.end >= pullback.t + pullback.fly, aspect + ": keep the conversion visible from its spoken cue through the pullback");
    assert.ok(conversion.y >= 0.1 && conversion.y <= 0.15, aspect + ": keep the conversion in the upper band during the move");
  }
});

test("Graphics Demo settles both closing lines on their spoken cues", async () => {
  const dir = join(ROOT, "examples", "graphics-demo");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  const timings = await estimatedTimings(script, base);
  const words = new Intl.Segmenter("zh", { granularity: "word" });
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...base, aspect }, script, storyboard, timings });
    assert.deepEqual(errors, []);
    const scene = timeline.scenes.find(({ id }) => id === "outro");
    const fade = scene.duration - (scene.transitionOut.frames - scene.transitionOut.tail) / timeline.fps;
    for (const [i, phrase] of ["太阳", "八分多钟前"].entries()) {
      const line = scene.props.lines[i];
      assert.ok(line.text.includes(phrase));
      assert.equal(line.style, i === 0 ? "rise" : "blur");
      const spoken = phraseTime(scene.lines, phrase);
      const settled = scene.cues[line.cue] + ([...words.segment(line.text)].length - 1) * 0.07 + 0.4;
      assert.ok(spoken !== null && settled <= spoken, `${aspect}: show the full line on “${phrase}”`);
      assert.ok(fade - settled >= 1, `${aspect}: hold the full line through the conclusion`);
    }
  }
});

test("SpaceX Motion clears the opening title and holds the ticker long enough to read", () => {
  const dir = join(ROOT, "examples", "spacex-motion");
  const read = (p) => json(join(dir, p));
  const script = read("plan/script.json"), storyboard = read("plan/storyboard.json"), assets = read("plan/assets.json");
  for (const asset of assets.items) asset.file = `assets/${asset.id}`;
  const timings = json(join(ROOT, "tests", "fixtures", "spacex-motion-timings.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...read("onevideo.json"), aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const [hook] = timeline.scenes;
    const title = hook.props.title;
    const ticker = hook.overlays.find((overlay) => overlay.text === "SPCX");
    assert.ok(title.t + title.duration + 0.3 <= ticker.t, `${aspect}: the title including its exit must end before SPCX`);
    assert.equal(ticker.t, hook.cues.spcx, `${aspect}: land on the ticker's spoken cue`);
    assert.ok(ticker.end - 0.3 - (ticker.t + 0.47) >= 1, `${aspect}: hold the ticker at full size and opacity for at least one second`);
    const question = hook.overlays.find((overlay) => overlay.text === "凭什么？");
    assert.ok(ticker.end <= question.t, `${aspect}: clear the ticker before the question`);
  }
});

test("SpaceX Motion keeps a local scrim on featured words over the launch plume", () => {
  const dir = join(ROOT, "examples", "spacex-motion");
  const read = (p) => json(join(dir, p));
  const script = read("plan/script.json"), storyboard = read("plan/storyboard.json"), assets = read("plan/assets.json");
  for (const asset of assets.items) asset.file = `assets/${asset.id}`;
  const timings = json(join(ROOT, "tests", "fixtures", "spacex-motion-timings.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...read("onevideo.json"), aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const [hook] = timeline.scenes;
    for (const text of ["SPCX", "凭什么？", "$1T+"]) {
      const overlay = hook.overlays.find((o) => o.type === "word" && o.text === text);
      assert.ok(overlay?.scrim > 0, `${aspect}: ${text} needs backing even without luma sidecars`);
    }
  }
});

test("SpaceX Motion holds the opening question before revealing the valuation", () => {
  const dir = join(ROOT, "examples", "spacex-motion");
  const read = (p) => json(join(dir, p));
  const script = read("plan/script.json"), storyboard = read("plan/storyboard.json"), assets = read("plan/assets.json");
  for (const asset of assets.items) asset.file = `assets/${asset.id}`;
  const timings = json(join(ROOT, "tests", "fixtures", "spacex-motion-timings.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...read("onevideo.json"), aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const [{ cues, overlays }] = timeline.scenes;
    const [ticker, question, valuation] = overlays;
    assert.equal(question.text, "凭什么？");
    assert.equal(question.style, "rise");
    assert.equal(valuation.text, "$1T+");
    assert.equal(valuation.t, cues.trillion, `${aspect}: keep the answer on its narration cue`);
    assert.ok(ticker.end <= question.t && question.end <= valuation.t, `${aspect}: keep the three callouts separate`);
    assert.ok(question.t + 0.4 <= cues.q && cues.q <= question.end - 0.3, `${aspect}: keep the question fully visible on its narration cue`);
    assert.ok(question.end - 0.3 - (question.t + 0.4) >= 1, `${aspect}: hold the question fully visible for at least one second`);
    const questionSounds = timeline.sfx.filter(({ at }) => at >= question.t && at < valuation.t);
    assert.deepEqual(questionSounds.map(({ at, sound }) => ({ at, sound })), [{ at: cues.q, sound: "ui-pop" }], `${aspect}: preserve the spoken beat without adding a cut impact`);
  }
});

test("SpaceX Motion settles its closing market cap comparison on the spoken valuation", () => {
  const dir = join(ROOT, "examples", "spacex-motion");
  const read = (p) => json(join(dir, p));
  const script = read("plan/script.json"), storyboard = read("plan/storyboard.json"), assets = read("plan/assets.json");
  for (const asset of assets.items) asset.file = `assets/${asset.id}`;
  const timings = json(join(ROOT, "tests", "fixtures", "spacex-motion-timings.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...read("onevideo.json"), aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const { duration, transitionOut, lines, props } = timeline.scenes.find((scene) => scene.id === "ipo");
    const cap = props.items.find((item) => item.id === "cap");
    const comparison = props.path.at(-1);
    const said = phraseTime(lines, "2.1万亿");
    const settled = Math.max(cap.t + 1.1, comparison.t + comparison.fly);
    const fade = duration - (transitionOut.frames - transitionOut.tail) / timeline.fps;
    assert.ok(comparison.focus.includes(cap.id));
    assert.ok(cap.t > phraseTime(lines, "19%"), aspect + ": introduce market cap after the prior statistic");
    assert.ok(said !== null && settled <= said, aspect + ": show the final bar and number on the spoken valuation");
    assert.ok(fade - settled >= 1, aspect + ": keep the final valuation readable for at least one second");
  }
});

test("SpaceX Motion shows connectivity revenue between the total and share callouts", () => {
  const dir = join(ROOT, "examples", "spacex-motion");
  const read = (p) => json(join(dir, p));
  const script = read("plan/script.json"), storyboard = read("plan/storyboard.json"), assets = read("plan/assets.json");
  for (const asset of assets.items) asset.file = `assets/${asset.id}`;
  const timings = json(join(ROOT, "tests", "fixtures", "spacex-motion-timings.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const { timeline, errors } = compileTimeline({ config: { ...read("onevideo.json"), aspect }, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);
    const { lines, overlays } = timeline.scenes.find((scene) => scene.id === "revenue");
    const [total, connectivity, share] = overlays;
    assert.equal(total.text, "$187亿");
    assert.ok(total.scrim > 0, aspect + ": keep the total legible over the bright liftoff footage without luma sidecars");
    assert.ok(total.end - 0.3 - (total.t + 0.47) >= 1, aspect + ": hold the total at full size and opacity for at least one second");
    assert.equal(connectivity.text, "连接业务 $114亿");
    assert.equal(connectivity.style, "rise");
    assert.equal(share.text, "连接业务 > 60%", aspect + ": attribute the share to the connectivity segment");
    const said = phraseTime(lines, "114亿");
    const settled = connectivity.t + 0.4;
    const fade = connectivity.end - 0.3;
    assert.ok(said !== null && settled <= said && said < fade, aspect + ": show the complete number on its spoken cue");
    assert.ok(total.end <= connectivity.t && connectivity.end <= share.t, aspect + ": keep the three callouts separate");
    assert.ok(connectivity.end - connectivity.t >= 1, aspect + ": keep the breakdown readable");
    assert.ok(fade - settled >= 1, aspect + ": keep the breakdown fully visible for at least one second");
  }
});

test("SpaceX IPO reveals total revenue and the loss explanation on their narration cues", () => {
  const ex = example();
  const [ipo, revenuePlan, profitPlan] = ["ipo", "revenue", "profit"].map((id) => ex.storyboard.scenes.find((s) => s.id === id));
  delete ipo.cues[ipo.props.cards[1].noteCue];
  delete ipo.props.cards[1].noteCue;
  delete revenuePlan.cues[revenuePlan.props.total.cue];
  delete revenuePlan.props.total;
  delete profitPlan.cues[profitPlan.props.right.itemCues[0]];
  delete profitPlan.props.right.itemCues;
  const { check: { timeline, errors }, applied } = fixPlan({ config: ex.config, root: ex.root }, { ...ex, assets: ex.fetchedAssets });
  assert.deepEqual(errors, []);
  for (const scene of ["ipo", "revenue", "profit"]) assert.ok(applied.some((fix) => fix.scene === scene && fix.path[0] === "cues"));
  const revenue = timeline.scenes.find((s) => s.id === "revenue");
  const totalCue = revenue.cues[revenue.props.total?.cue];
  const totalLine = revenue.lines.find((line) => line.text.includes("187亿"));
  assert.ok(totalCue >= totalLine.start && totalCue < totalLine.end);
  assert.ok(totalCue < revenue.cues[revenue.props.segments[0].cue]);
  const profit = timeline.scenes.find((s) => s.id === "profit");
  const dragCue = profit.cues[profit.props.right.itemCues?.[0]];
  const dragLine = profit.lines.find((line) => line.text.includes("主要拖累"));
  assert.ok(dragCue > profit.cues[profit.props.right.cue]);
  assert.ok(dragCue >= dragLine.start - 0.21 && dragCue < dragLine.end);
  assert.ok(timeline.scenes.find((s) => s.id === "ipo").props.cards[1].noteCue);
});

test("approve script blocks an unsourced number even before a storyboard exists", () => {
  const dir = exampleProject();
  rmSync(join(dir, "plan", "storyboard.json"));
  const script = json(join(dir, "plan", "script.json"));
  script.scenes[0].narration += "市场规模将达到777万亿。";
  writeFileSync(join(dir, "plan", "script.json"), JSON.stringify(script));
  const r = ov(dir, "approve", "script");
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /"777万亿" not found in research facts/);
});

test("validate reports an unfetched media asset instead of crashing", () => {
  const dir = exampleProject();
  const sb = json(join(dir, "plan", "storyboard.json"));
  sb.scenes.splice(1, 0, { id: "photo", type: "media", duration: 3, props: { asset: "rocket" } });
  const script = json(join(dir, "plan", "script.json"));
  script.scenes.splice(1, 0, { id: "photo" });
  writeFileSync(join(dir, "plan", "storyboard.json"), JSON.stringify(sb));
  writeFileSync(join(dir, "plan", "script.json"), JSON.stringify(script));
  writeFileSync(join(dir, "plan", "assets.json"), JSON.stringify({ items: [{ id: "rocket", query: "falcon 9", license: "PD" }] }));
  writeFileSync(join(dir, "plan", "timings.json"), readFileSync(join(ROOT, "tests", "fixtures", "spacex-timings.json")));
  const r = ov(dir, "validate");
  assert.doesNotMatch(r.stderr, /TypeError/);
  assert.match(r.stdout, /\[timeline\] asset "rocket" not fetched/);
});

test("approvals survive copying the project to another directory", () => {
  const dir = exampleProject();
  assert.equal(ov(dir, "approve", "research").status, 0);
  const copy = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "copy");
  cpSync(dir, copy, { recursive: true });
  assert.match(ov(copy, "status").stdout, /research\s+approved/);
});

test("publish requires the review stage to be approved", () => {
  const dir = exampleProject();
  const read = (f) => json(join(dir, "plan", f));
  const { timeline } = compileTimeline({ config: json(join(dir, "onevideo.json")), script: read("script.json"), storyboard: read("storyboard.json"), timings: json(join(ROOT, "tests", "fixtures", "spacex-timings.json")), research: read("research.json") });
  writeFileSync(join(dir, "plan", "timeline.json"), JSON.stringify(timeline));
  const project = { root: dir, config: json(join(dir, "onevideo.json")), paths: { out: join(dir, "out") } };
  const video = join(dir, "out", `${project.config.name}.mp4`);
  const file = join(dir, "out", "versions", "v1.mp4");
  mkdirSync(join(dir, "out", "versions"));
  writeFileSync(file, "cut 1");
  recordRender(project, { v: 1, file }, { alias: video });
  const subject = { ...reviewSubject(project), version: "out/versions/v1.mp4" };
  writeFileSync(join(dir, "plan", "review.json"), JSON.stringify({ verdict: "pass", checks: [], frames: [], subject, evidence: { timelineMatches: true } }));
  const denied = ov(dir, "publish");
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /review stage is awaiting-approval/);
  assert.equal(ov(dir, "publish", "--force").status, 1);
  assert.equal(ov(dir, "approve", "review").status, 0);
  const ok = ov(dir, "publish");
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(readFileSync(join(dir, "out", "publish", "captions.srt"), "utf8").length > 0);
  // The player site receives exactly the QC-approved version, not the mutable alias.
  const pub = json(join(dir, "plan", "publish.json"));
  assert.equal(pub.video, "out/versions/v1.mp4");
  assert.equal(pub.videoSha256, subject.sha256);
  assert.match(pub.rendered, /^\d{4}-\d\d-\d\dT/);
  // A replacement version of the same size and mtime still cannot be published.
  rmSync(video);
  cpSync(file, video);
  const fixedTime = 1_700_000_000;
  utimesSync(file, fixedTime, fixedTime);
  const before = statSync(file);
  writeFileSync(file, "cut B");
  utimesSync(file, fixedTime, fixedTime);
  assert.equal(statSync(file).mtimeMs, before.mtimeMs);
  assert.equal(statSync(file).size, before.size);
  assert.match(ov(dir, "publish", "--force").stderr, /v1\.mp4 is missing or has different bytes/);
  assert.match(ov(dir, "publish", "--web-only").stderr, /no longer matches the QC-approved bytes/);
  writeFileSync(file, "cut 1");
  utimesSync(video, fixedTime, fixedTime);
  writeFileSync(video, "cut A");
  utimesSync(video, fixedTime, fixedTime);
  assert.match(ov(dir, "publish").stderr, /was rendered again after QC or its bytes changed/);
  // A new render after sign-off is not the cut that was reviewed.
  writeFileSync(video, "cut 2, longer");
  const again = ov(dir, "publish");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /review stage is stale \(out\/spacex-ipo\.mp4 was rendered again after QC/);
  assert.match(ov(dir, "approve", "review").stderr, /cannot approve "review"/);
});

test("a QC report that does not name its render cannot be approved", () => {
  const dir = exampleProject();
  writeFileSync(join(dir, "plan", "review.json"), JSON.stringify({ verdict: "pass", checks: [], frames: [] }));
  assert.match(ov(dir, "status").stdout, /review\s+stale/);
  const r = ov(dir, "approve", "review");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not record which render it checked/);
});

test("<command> --help prints its usage instead of running it", () => {
  const dir = exampleProject();
  for (const flag of ["--help", "-h"]) {
    const r = ov(dir, "publish", "--force", flag);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^onevideo publish \[--stems\]/);
  }
  assert.ok(!existsSync(join(dir, "out", "publish")));
});

test("init rejects an aspect the timeline cannot lay out", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "bad");
  const r = ov(ROOT, "init", dir, "--aspect", "3:2");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--aspect "3:2": one of 16:9, 9:16, 1:1, 4:5/);
  assert.ok(!existsSync(dir));
});

test("shared API keys only go to trusted hosts", () => {
  const saved = { ...process.env };
  try {
    process.env.MANGO_API_KEY = "sk-test-shared";
    process.env.HOME = mkdtempSync(join(tmpdir(), "ov-home-"));
    delete process.env.ONEVIDEO_KEY_HOSTS;
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://api.mangoqwq.com/v1").key, "sk-test-shared");
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://evil.example/v1"), null);
    assert.throws(() => requireApiKey("MANGO_API_KEY", "https://evil.example/v1"), /dedicated variable/);
    process.env.OTHER_KEY = "sk-other";
    assert.equal(resolveApiKey("OTHER_KEY", "https://evil.example/v1").key, "sk-other");
    process.env.ONEVIDEO_KEY_HOSTS = "relay.example";
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://relay.example/v1").key, "sk-test-shared");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("zcode provider config is opt-in", () => {
  const saved = { ...process.env };
  try {
    delete process.env.ONEVIDEO_API_KEY;
    delete process.env.MANGO_API_KEY;
    process.env.HOME = mkdtempSync(join(tmpdir(), "ov-home-"));
    mkdirSync(join(process.env.HOME, ".zcode", "v2"), { recursive: true });
    writeFileSync(join(process.env.HOME, ".zcode", "v2", "provider_config.json"), "provider sk-zcodeproviderfakekey012345");
    delete process.env.ONEVIDEO_ZCODE_PROVIDER;
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://api.mangoqwq.com/v1"), null);
    process.env.ONEVIDEO_ZCODE_PROVIDER = "1";
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://api.mangoqwq.com/v1").key, "sk-zcodeproviderfakekey012345");
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://evil.example/v1"), null);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("render concurrency defaults by cores and memory", async () => {
  const { autoConcurrency } = await import("../cli/commands/render.mjs");
  assert.equal(autoConcurrency(2, 1.9e9), 1);
  assert.equal(autoConcurrency(2, 16e9), 2);
  assert.equal(autoConcurrency(16, 64e9), 4);
  assert.equal(autoConcurrency(8, 4e9), 2);
});

test("render normalizes an extensionless H.264 output before creating its sidecar", async () => {
  const { h264OutputPath } = await import("../cli/commands/render.mjs");
  assert.equal(h264OutputPath("cut"), "cut.mp4");
  assert.equal(h264OutputPath("my.project/cut"), "my.project/cut.mp4");
  assert.equal(h264OutputPath("my.project/cut.mp4"), "my.project/cut.mp4");
});

test("render --aspect keeps a variant's timeline, caption timings and voice files apart", async () => {
  const { withAspect, aspectTag } = await import("../cli/lib/timeline/aspect.mjs");
  const root = "/p";
  const project = { root, config: { name: "demo", aspect: "16:9", width: 1920 }, p: (...xs) => join(root, ...xs), paths: { timeline: "/p/plan/timeline.json", timings: "/p/plan/timings.json", audioDir: "/p/public/audio" } };
  assert.equal(withAspect(project, undefined), project);
  assert.equal(aspectTag("9:16"), "9x16");
  const v = withAspect(project, "9:16");
  assert.equal(v.aspect, "9:16");
  assert.equal(v.config.aspect, "9:16");
  assert.equal(v.config.width, undefined);
  assert.equal(v.paths.timeline, join(root, "plan", "timeline.9x16.json"));
  assert.equal(v.paths.timings, join(root, "plan", "timings.9x16.json"));
  assert.equal(v.paths.audioDir, join(root, "public", "audio", "9x16"));
  assert.equal(v.paths.audioRel, "audio/9x16");
  assert.equal(project.paths.timings, "/p/plan/timings.json");
  assert.throws(() => withAspect(project, "3:2"), /one of 16:9, 9:16, 1:1, 4:5/);
});

test("validate --aspect rejects saved portrait timings after narration changes", (t) => {
  const { root, config, script, storyboard, research, fetchedAssets, timings } = example();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "plan"));
  const save = (path, value) => writeFileSync(join(root, path), JSON.stringify(value));
  save("onevideo.json", config);
  script.scenes[0].narration += " 这个句子后来加入。";
  save("plan/script.json", script);
  save("plan/storyboard.json", storyboard);
  save("plan/research.json", research);
  save("plan/assets.json", fetchedAssets);
  save("plan/timings.9x16.json", timings);
  save("plan/timings.json", timings);
  const result = ov(root, "validate", "--aspect", "9:16", "--json");
  const report = JSON.parse(result.stdout);
  assert.ok(report.errors.some((i) => i.gate === "timings" && /9:16.*stale/.test(i.msg)), JSON.stringify(report.errors));
  assert.equal(result.status, 1);
});

// The baseline a fresh project starts from: the motion example compiles with recorded voice
// timings, stand-in media and no rhythm warnings — no TTS, network or render needed.
test("init --example spacex-motion compiles to a rhythm-clean timeline", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-smoke-")), "spacex-motion");
  assert.equal(ov(ROOT, "init", dir, "--example", "spacex-motion").status, 0);
  cpSync(join(ROOT, "tests", "fixtures", "spacex-motion-timings.json"), join(dir, "plan", "timings.json"));
  const manifest = json(join(dir, "plan", "assets.json"));
  for (const a of manifest.items) a.file = `assets/${a.id}.${a.kind === "video" ? "mp4" : "jpg"}`;
  writeFileSync(join(dir, "plan", "assets.json"), JSON.stringify(manifest));
  const config = json(join(dir, "onevideo.json"));
  const sfx = ["whoosh-soft", "whoosh-cinematic", "ui-pop", "impact-05", "whoosh", "pop", "success-sting"].map((s) => `sfx/${s}.wav`);
  for (const f of [...manifest.items.map((a) => a.file), ...sfx, config.music.file]) {
    mkdirSync(join(dir, "public", f, ".."), { recursive: true });
    writeFileSync(join(dir, "public", f), "");
  }
  // An empty external store, so a machine with the licensed sfx library picks the same sounds as CI.
  const opts = { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: dir, ONEVIDEO_LIBRARY_EXT: mkdtempSync(join(tmpdir(), "ov-ext-")) } };
  const prepared = spawnSync(process.execPath, [CLI, "sfx"], opts);
  assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
  const r = spawnSync(process.execPath, [CLI, "timeline"], opts);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /\[rhythm\]/);
  const t = json(join(dir, "plan", "timeline.json"));
  assert.deepEqual(t.scenes.map((s) => s.id).slice(0, 3), ["hook", "ipo", "revenue"]);
  assert.ok(t.duration > 30 && t.duration < 45, `duration ${t.duration}`);
});

test("ONEVIDEO_API_BASE moves the default relay and its key trust to another gateway", () => {
  const saved = { ...process.env };
  try {
    delete process.env.ONEVIDEO_KEY_HOSTS;
    process.env.MANGO_API_KEY = "sk-test-shared";
    process.env.HOME = mkdtempSync(join(tmpdir(), "ov-home-"));
    delete process.env.ONEVIDEO_API_BASE;
    assert.equal(viaApiBase("https://api.mangoqwq.com/v1/audio/speech"), "https://api.mangoqwq.com/v1/audio/speech");
    process.env.ONEVIDEO_API_BASE = "http://10.0.0.5:3000/v1/";
    assert.equal(viaApiBase("https://api.mangoqwq.com/v1/audio/speech"), "http://10.0.0.5:3000/v1/audio/speech");
    assert.equal(viaApiBase("https://example.com/v1/x"), "https://example.com/v1/x");
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://api.mangoqwq.com/v1").key, "sk-test-shared");
    assert.equal(resolveApiKey("MANGO_API_KEY", "http://10.0.0.5:8317/v1").key, "sk-test-shared");
    assert.equal(resolveApiKey("MANGO_API_KEY", "https://api.mangoqwq.com.evil.example/v1"), null);
    assert.equal(resolveApiKey("MANGO_API_KEY", "http://10.0.0.6:3000/v1"), null);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("graphics pipeline: the drawn example compiles with no media, and asset search is refused", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "drawn");
  assert.equal(ov(ROOT, "init", dir, "--example", "graphics-demo").status, 0);
  const config = json(join(dir, "onevideo.json"));
  assert.equal(config.pipeline, "graphics");
  assert.equal(config.drawn, true);
  assert.ok(!existsSync(join(dir, "plan", "assets.json")));
  // Caption timings ESTIMATED from the script (no TTS here), with the real line hashes.
  writeFileSync(join(dir, "plan", "timings.json"), JSON.stringify(await estimatedTimings(json(join(dir, "plan", "script.json")), config)));
  const r = ov(dir, "timeline", "--force");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = r.stdout + r.stderr;
  assert.doesNotMatch(out, /\[(drawn|density|schema:\w+|facts|ids)\]/);
  assert.doesNotMatch(out, /consecutive "zoom" transitions/);
  const tl = json(join(dir, "plan", "timeline.json"));
  assert.ok(!JSON.stringify(tl.scenes).includes('"asset"'));
  assert.ok(tl.scenes.some((s) => s.background === "particles"));
  assert.equal(tl.scenes.find((s) => s.id === "travel").transitionIn.type, "cut");
  assert.equal(tl.sfx.find((s) => s.motion === "fly")?.volume, 0.24);

  const sb = json(join(dir, "plan", "storyboard.json"));
  sb.scenes[1].backdrop = { asset: "earth-photo" };
  writeFileSync(join(dir, "plan", "storyboard.json"), JSON.stringify(sb));
  const v = ov(dir, "validate");
  assert.equal(v.status, 1);
  assert.match(v.stdout + v.stderr, /\[drawn\] scene "earth" uses media in a drawn project: backdrop\.asset "earth-photo"/);

  const a = ov(dir, "assets", "suggest", "--no-llm");
  assert.equal(a.status, 1);
  assert.match(a.stderr, /drawn by code \(pipeline graphics\)/);
});

test("keeper example: tableau refs resolve, the world joins by fade or dip, nothing framed badly", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "keeper");
  assert.equal(ov(ROOT, "init", dir, "--example", "keeper").status, 0);
  const config = json(join(dir, "onevideo.json"));
  writeFileSync(join(dir, "plan", "timings.json"), JSON.stringify(await estimatedTimings(json(join(dir, "plan", "script.json")), config)));
  const r = ov(dir, "timeline", "--force");
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.doesNotMatch(out, /\[(framing|grounding|drawn|schema:\w+)\]|continues one world/);
  const tl = json(join(dir, "plan", "timeline.json"));
  const fire = tl.scenes.find((s) => s.id === "fire");
  assert.ok(!JSON.stringify(tl.scenes).includes('"on":'));
  assert.ok(fire.props.camera.every((k) => typeof k.x === "number" && typeof k.y === "number"));
  const keeper = fire.props.elements.find((e) => e.id === "keeper"), lh = fire.props.elements.find((e) => e.id === "lh");
  const sbPath = join(dir, "plan", "storyboard.json"), sb = json(sbPath);
  const { dx } = sb.scenes.find((s) => s.id === "fire").props.elements.find((e) => e.id === "keeper");
  assert.ok(Math.abs(keeper.x - (lh.x + dx)) < 1e-3);
  for (const id of ["voyage", "storm", "fire", "home"]) assert.ok(["fade", "dip"].includes(tl.scenes.find((s) => s.id === id).transitionIn.type), id);
  // One world told in six shots is not a variety repeat.
  assert.doesNotMatch(out, /\[variety\]/);
  // The hut set past the cliff's edge again: `fix --apply` puts it back on the rock.
  sb.scenes[0].props.elements.find((e) => e.id === "hut").x = 0.31;
  writeFileSync(sbPath, JSON.stringify(sb));
  const f = ov(dir, "fix", "--apply");
  assert.equal(f.status, 0, f.stdout + f.stderr);
  const hut = json(sbPath).scenes[0].props.elements.find((e) => e.id === "hut");
  assert.ok(hut.x < 0.27, `hut x ${hut.x}`);
  assert.doesNotMatch(ov(dir, "validate").stdout, /\[grounding\]/);
});

test("postman example: an inland world compiles clean, the walker keeps to the nearest ridge", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "postman");
  assert.equal(ov(ROOT, "init", dir, "--example", "postman").status, 0);
  const config = json(join(dir, "onevideo.json"));
  writeFileSync(join(dir, "plan", "timings.json"), JSON.stringify(await estimatedTimings(json(join(dir, "plan", "script.json")), config)));
  const r = ov(dir, "timeline", "--force");
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.doesNotMatch(out, /\[(framing|grounding|drawn|cues|variety|schema:\w+)\]|continues one world/);
  const tl = json(join(dir, "plan", "timeline.json"));
  assert.ok(!JSON.stringify(tl.scenes).includes('"on":'));
  const walk = tl.scenes.find((s) => s.id === "walk"), postman = walk.props.elements.find((e) => e.id === "postman");
  const hills = walk.props.elements.find((e) => e.id === "hills");
  assert.deepEqual(postman.follow, { id: "hills", k: hills.layers - 1, dy: 0 });
  for (const t of [0, 4, 8]) {
    const s = stateAt(postman, walk.props.elements, t);
    assert.ok(Math.abs(s.y - ridgeTop(elementAt(hills, t), hills.layers - 1, s.x).y) < 1e-9, `t=${t}`);
  }
  assert.deepEqual(tl.scenes.map((s) => [s.id, s.transitionIn.type]), [
    ["hook", "cut"], ["walk", "cut"], ["snow", "dip"], ["lights", "cut"], ["dawn", "dip"], ["credits", "dip"],
  ]);
});

test("Postman fits its closing production credit on one line in both aspects", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { width, height } = timeline;
    const { props: { subtitle } } = timeline.scenes.find(({ id }) => id === "credits");
    const portrait = aspect === "9:16", u = Math.min(width, height) / 1080;
    const subtitleWidth = textEms(subtitle, 0.62) * (portrait ? 42 : 38) * u;
    const room = 0.85 * (width - 2 * (portrait ? 64 : 96) * u);
    assert.match(subtitle, /^OneVideo · .*绘制.*配乐$/);
    assert.ok(subtitleWidth <= room, `${aspect}: keep the production credit on one line`);
  }
});

test("Postman shows the town under a readable title while introducing it", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { lines, props } = timeline.scenes.find((scene) => scene.id === "hook");
    const t = lines.find(({ text }) => text.includes("小镇")).end - 0.2;
    const frame = { W: timeline.width, H: timeline.height };
    const town = props.elements.find(({ id }) => id === "town");
    const title = props.elements.find(({ id }) => id === "title");
    const { depth, box } = elementGeometry(stateAt(town, props.elements, t), frame);
    const [left, , right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, stageOf(frame.W, frame.H).kx);
    const visibleWidth = Math.min(1, right) - Math.max(0, left);
    assert.ok(visibleWidth >= 0.8 * (right - left) && bottom <= 0.76, aspect + ": frame the town above the captions during its introduction");
    assert.ok(title.to[0].t - (title.t + title.fade) >= 1, aspect + ": hold the opening title at full opacity for at least one second");
  }
});

test("Postman frames Zhou and the town together when the narrator says he enters it", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { props, lines } = timeline.scenes.find(({ id }) => id === "walk");
    const mention = phraseTime(lines, "走进镇子");
    assert.ok(mention !== null);
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const subjects = ["postman", "town"].map((id) => props.elements.find((el) => el.id === id));
    for (let f = Math.floor(mention * timeline.fps); f < lines.at(-1).end * timeline.fps; f++) {
      const t = f / timeline.fps;
      const cam = cameraAt(props.camera, t);
      for (const el of subjects) {
        const { depth, box } = elementGeometry(stateAt(el, props.elements, t), frame);
        const [left, top, right, bottom] = boxOnScreen(cam, depth, box, kx);
        assert.ok(left >= 0.02 && top >= 0.05 && right <= 0.98 && bottom <= 0.76,
          `${aspect} ${t.toFixed(2)}s: keep ${el.id} fully in view above the captions`);
      }
    }
  }
});

test("Postman's snowy close-up settles before the lantern dims", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { cues, lines, props } = timeline.scenes.find(({ id }) => id === "snow");
    const shot = props.camera.at(-1);
    const mention = phraseTime(lines, "他的马灯");
    assert.ok(mention !== null && shot.t <= mention && shot.t + shot.dur <= cues.lamp,
      `${aspect}: settle on Zhou before his lantern starts to dim`);
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const postman = props.elements.find(({ id }) => id === "postman");
    const { depth, box } = elementGeometry(stateAt(postman, props.elements, cues.lamp), frame);
    const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, cues.lamp), depth, box, kx);
    assert.ok(left >= 0.05 && right <= 0.95 && top >= 0.05 && bottom <= 0.75 && bottom - top >= 0.18,
      `${aspect}: show a recognizable, fully framed Zhou and his lantern`);
  }
});

test("Postman pulls back to the valley before cutting attention back to the lantern", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const lights = timeline.scenes.find((scene) => scene.id === "lights");
    const wide = lights.props.camera.find(({ cue }) => cue === "wide");
    const lantern = lights.props.camera.at(-1);
    assert.ok(wide.t < lights.cues.valley, `${aspect}: pull back as the narrator introduces the whole town`);
    assert.ok(wide.t + wide.dur < lantern.t, `${aspect}: let the valley shot settle before moving to the lantern`);
  }
});

test("Postman's windows light up during the spoken lighting line", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { cues, lines, props } = timeline.scenes.find((scene) => scene.id === "lights");
    const town = props.elements.find(({ id }) => id === "town");
    const lit = (t) => stateAt(town, props.elements, t).lit;
    const spoken = phraseTime(lines, "点亮了");
    const line = lines.find(({ text }) => text.includes("点亮了"));
    assert.ok(spoken > cues.all && line, `${aspect}: find the spoken lighting line`);
    assert.equal(lit(cues.all), 0, `${aspect}: the windows start dark`);
    assert.ok(lit((cues.all + spoken) / 2) >= 0.25, `${aspect}: the windows visibly start lighting within the line`);
    assert.equal(lit(line.end), 1, `${aspect}: the town is lit before the line ends`);
  }
});

test("Postman holds on Zhou's reaction before dipping to dawn", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { duration, lines, props, transitionOut } = timeline.scenes.find(({ id }) => id === "lights");
    const shot = props.camera.at(-1);
    assert.equal(shot.cue, "see");
    const settled = shot.t + shot.dur;
    const dipStart = duration - (transitionOut.frames - transitionOut.tail) / timeline.fps;
    assert.ok(settled <= lines.at(-1).end, `${aspect}: reach the close-up while the narrator says Zhou saw the town`);
    assert.ok(dipStart - settled >= 1, `${aspect}: give the reaction one second before the dip starts`);
    const frame = { W: timeline.width, H: timeline.height };
    const postman = props.elements.find(({ id }) => id === "postman");
    const { depth, box } = elementGeometry(stateAt(postman, props.elements, settled), frame);
    const camera = cameraAt(props.camera, settled);
    const [left, top, right, bottom] = boxOnScreen(camera, depth, box, stageOf(frame.W, frame.H).kx);
    assert.ok(left >= 0.05 && right <= 0.95 && top >= 0.05 && bottom <= 0.75, `${aspect}: keep Zhou in frame above the caption`);
  }
});

test("Postman shows the whole illuminated town during the valley reveal", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { cues, props } = timeline.scenes.find((scene) => scene.id === "lights");
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const town = props.elements.find(({ id }) => id === "town");
    const lantern = props.camera.at(-1);
    for (let t = cues.valley; t < lantern.t; t += 1 / timeline.fps) {
      const { depth, box } = elementGeometry(stateAt(town, props.elements, t), frame);
      const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
      assert.ok(left >= 0.03 && right <= 0.97 && top >= 0.05 && bottom <= 0.8, aspect + " " + t.toFixed(2) + "s: keep the lit town in frame above the captions");
    }
  }
});

test("Postman's dawn sun rises clear of the ridges before the credits", async () => {
  const dir = join(ROOT, "examples", "postman");
  const base = json(join(dir, "onevideo.json"));
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...base, aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { duration, props, transitionOut } = timeline.scenes.find(({ id }) => id === "dawn");
    const { elements, camera } = props;
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const sun = elements.find(({ id }) => id === "sun");
    const hills = elements.find(({ type }) => type === "hills");
    const sunAndCrest = (t) => {
      const cam = cameraAt(camera, t);
      const { depth, box } = elementGeometry(stateAt(sun, elements, t), frame);
      const [left, top, right, bottom] = boxOnScreen(cam, depth, box, kx);
      const ridge = stateAt(hills, elements, t);
      const crest = Math.min(...Array.from({ length: ridge.layers }, (_, k) => {
        const layer = ridgeDepth(ridge, k);
        const [x0] = onScreen(cam, layer, [0, 0], kx);
        const [x1] = onScreen(cam, layer, [1, 0], kx);
        return Math.min(...[left, (left + right) / 2, right].map((x) => {
          const worldX = (x - x0) / (x1 - x0);
          return onScreen(cam, layer, [worldX, ridgeTop(ridge, k, worldX).y], kx)[1];
        }));
      }));
      return { left, top, right, bottom, crest };
    };
    const opening = sunAndCrest(0);
    assert.ok(opening.top > opening.crest, `${aspect}: begin behind the mountains`);
    const dip = duration - (transitionOut.frames - transitionOut.tail) / timeline.fps;
    for (let i = 1; i <= timeline.fps; i++) {
      const { left, top, right, bottom, crest } = sunAndCrest(dip - i / timeline.fps);
      assert.ok(left >= 0.05 && right <= 0.95 && top >= 0.05 && bottom < crest,
        `${aspect}: keep the full sun above the mountains and in frame for one second before the dip`);
    }
  }
});

test("Postman stays in frame while he delivers the letters at dawn", async () => {
  const dir = join(ROOT, "examples", "postman");
  const script = json(join(dir, "plan", "script.json"));
  const storyboard = json(join(dir, "plan", "storyboard.json"));
  for (const aspect of ["16:9", "9:16"]) {
    const config = { ...json(join(dir, "onevideo.json")), aspect };
    const { timeline, errors } = compileTimeline({ config, script, storyboard, timings: await estimatedTimings(script, config) });
    assert.deepEqual(errors, []);
    const { cues, duration, props, start } = timeline.scenes.find((scene) => scene.id === "dawn");
    const frame = { W: timeline.width, H: timeline.height };
    const { kx } = stageOf(frame.W, frame.H);
    const zhou = props.elements.find(({ id }) => id === "zhou");
    for (let t = cues.in; t < duration; t += 1 / timeline.fps) {
      const { depth, box } = elementGeometry(stateAt(zhou, props.elements, t), frame);
      const [left, top, right, bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
      assert.ok(left >= 0.05 && right <= 0.95 && top >= 0.05 && bottom <= 0.95, aspect + " " + t.toFixed(2) + "s: keep Zhou inside the frame");
    }
    const portrait = aspect === "9:16";
    const u = Math.min(frame.W, frame.H) / 1080;
    const captions = timeline.captions.items.filter(({ scene }) => scene === "dawn");
    assert.ok(timeline.captions.enabled && captions.length > 0);
    for (const window of captionWindows(captions)) {
      const [, , , plateHeight] = authoredCaptionBox(window.item.text, 0, frame.W, frame.H, portrait);
      const captionTop = 1 - (portrait ? 300 : 46) * u / frame.H - plateHeight;
      for (let f = Math.ceil(window.start * timeline.fps); f < window.end * timeline.fps; f++) {
        const t = f / timeline.fps - start;
        const { depth, box } = elementGeometry(stateAt(zhou, props.elements, t), frame);
        const [, , , bottom] = boxOnScreen(cameraAt(props.camera, t), depth, box, kx);
        assert.ok(bottom <= captionTop - 0.02, `${aspect} ${t.toFixed(2)}s: keep Zhou above the narration captions`);
      }
    }
  }
});

test("init --pipeline graphics carries the drawn defaults", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ov-cli-")), "g");
  assert.equal(ov(ROOT, "init", dir, "--pipeline", "graphics", "--style", "vector-flow").status, 0);
  const c = json(join(dir, "onevideo.json"));
  assert.equal(c.drawn, true);
  assert.equal(c.style, "vector-flow");
  assert.equal(c.gates.minAssetsPerMinute, 0);
  assert.match(ov(dir, "status").stdout, /storyboard/);
  assert.doesNotMatch(ov(dir, "status").stdout, /\bassets\b/);
});
