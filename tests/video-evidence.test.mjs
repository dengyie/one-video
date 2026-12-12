import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { claimEvidenceGate, claimSourceGate } from "../cli/lib/review/gates-intent.mjs";
import { rhythmGate, schemaGate, slideshowRiskGate, storyboardGate } from "../cli/lib/review/gates.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { estimatedTimings } from "./helpers.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

function sample(name) {
  const root = `examples/${name}`;
  return {
    config: read(`${root}/onevideo.json`),
    script: read(`${root}/plan/script.json`),
    research: read(`${root}/plan/research.json`),
    before: read(`${root}/plan/storyboard.json`),
    after: read(`${root}/storyboard.v2.json`),
  };
}

function cutState(timeline) {
  const { version, aspect, width, height, fps, totalFrames, narration, captions, music, sfx, soundDirection, chapters } = timeline;
  const scenes = timeline.scenes.map(({ id, from, durationInFrames, audio, transitionIn, transitionOut }) =>
    ({ id, from, durationInFrames, audio, transitionIn, transitionOut }));
  return { version, aspect, width, height, fps, totalFrames, narration, captions, music, sfx, soundDirection, chapters, scenes };
}

function compile({ config, script, research }, storyboard, assets, timings) {
  assert.deepEqual(schemaGate("storyboard", storyboard), []);
  assert.deepEqual(schemaGate("assets", assets), []);
  const issues = [...storyboardGate(storyboard, script, config, assets), ...slideshowRiskGate(storyboard, assets)];
  assert.deepEqual(issues.filter((item) => item.level === "error"), []);
  const { errors, timeline } = compileTimeline({ config, script, research, storyboard, assets, timings });
  assert.deepEqual(errors, []);
  return timeline;
}

function cueShot(scene, authored, cue, claim) {
  const key = authored.shots.findIndex((shot) => shot.cue === cue);
  assert.ok(key >= 0, `${scene.id} should use cue ${cue} on a shot`);
  if (claim) assert.deepEqual(authored.shots[key].evidence?.map((binding) => binding.claim), [claim]);
  const shot = scene.shots.find((shot) => shot.k === key);
  assert.equal(shot?.t, scene.cues[cue]);
  assert.ok(shot.t >= 0 && shot.t < scene.duration);
  return shot;
}

test("P0 V2 ties all four director claims to their visible cues without changing the cut or audio plan", async () => {
  const p0 = sample("p0-documentary");
  const intent = read("examples/p0-documentary/plan/intent.json");
  const assets = read("examples/p0-documentary/plan/assets.json");
  const timings = await estimatedTimings(p0.script, p0.config);
  const { sceneCutFrames, clip } = read("examples/p0-documentary/plan/baseline.json");
  for (const [i, { id, hold }] of p0.before.scenes.entries()) {
    const next = p0.before.scenes[i + 1];
    const frames = (next ? sceneCutFrames[next.id] : clip.frames) - sceneCutFrames[id];
    const take = timings.scenes[id];
    const duration = (frames - 1e-5) / clip.fps - hold;
    const scale = duration / take.duration;
    take.duration = duration;
    take.lines = take.lines.map((line) => ({ ...line, start: line.start * scale, end: line.end * scale }));
  }
  assert.deepEqual(claimSourceGate(intent, p0.research, p0.script), []);
  assert.deepEqual(claimEvidenceGate(intent, p0.script, p0.after), []);

  const before = compile(p0, p0.before, assets, timings);
  const after = compile(p0, p0.after, assets, timings);
  assert.deepEqual(cutState(after), cutState(before));
  assert.equal(after.version, 1);
  assert.equal(after.aspect, "16:9");
  assert.deepEqual(after.assets, before.assets);
  assert.ok(rhythmGate(before, p0.config).some((finding) => finding.at?.scene === "dates"));
  assert.deepEqual(rhythmGate(after, p0.config), []);
  assert.deepEqual(after.scenes.map((scene) => scene.type), ["footage", "footage", "media", "timeline", "bar-compare"]);
  const [opening, launch, bootprint, , dates] = after.scenes;
  assert.equal(opening.props.asset, launch.props.asset);
  assert.ok(Math.abs(launch.props.startFrom - opening.durationInFrames / after.fps) < 0.001);
  const launchShot = cueShot(launch, p0.after.scenes[1], "launchDate", "launch-date");
  assert.equal(launch.overlays[0].t, launchShot.t);
  assert.match(launch.overlays[0].subtitle, /E-8.*1969-07-16/);
  const archive = cueShot(bootprint, p0.after.scenes[2], "archivePhoto", "bootprint-photo");
  const tread = cueShot(bootprint, p0.after.scenes[2], "tread");
  assert.ok(bootprint.overlays[0].t <= archive.t && archive.t < tread.t && tread.zoom > archive.zoom);
  assert.match(bootprint.overlays[0].subtitle, /AS11-40-5877/);

  const datum = (id) => p0.research.facts.find((fact) => fact.id === id);
  for (const [i, [cue, claim]] of [["landing", "landing-offset"], ["return", "return-offset"]].entries()) {
    const shot = cueShot(dates, p0.after.scenes[4], cue, claim);
    assert.equal(dates.props.items[i].cue, cue);
    assert.equal(dates.props.items[i].value, datum(claim).value);
    assert.equal(dates.props.format.suffix.trim(), datum(claim).unit);
    assert.ok(dates.overlays[0].t < shot.t && shot.t < dates.overlays[1].t);
    assert.match(dates.overlays[0].text, new RegExp(datum(claim).source.publisher));
  }
  assert.equal(dates.props.max, 8);
  assert.match(dates.header.subtitle, /7 月 16 日.*单位：天/);
  assert.match(dates.overlays[1].text, /≠ 精确航时/);
});

test("C1 V2 identifies archival video, archival photo, and generated video or fallback without treating it as evidence", async () => {
  const c1 = sample("mixed-source");
  const timings = await estimatedTimings(c1.script, c1.config);
  const publicSources = read("examples/mixed-source/plan/assets.json");
  c1.before.scenes.find(({ id }) => id === "horizon").props.asset = "horizon-drift";
  for (const [mode, kind] of [["clip", "video"], ["fallback", "image"]]) {
    const assets = read(`references/phase-c-acceptance/c1-assets-${mode}.json`);
    for (const asset of assets.items) {
      const source = publicSources.items.find(({ id }) => id === asset.id);
      if (source?.url) Object.assign(asset, { url: source.url, ...(source.clip && { clip: source.clip }) });
    }
    const after = compile(c1, c1.after, assets, timings);
    const before = compile(c1, c1.before, assets, timings);
    assert.deepEqual(cutState(after), cutState(before));
    const [launch, bootprint, horizon] = after.scenes;
    for (const [scene, assetKind, label] of [
      [launch, "video", "NASA 档案实拍"],
      [bootprint, "image", "NASA 月面档案照片"],
      [horizon, kind, "AI 生成示意"],
    ]) {
      assert.equal(after.assets[scene.props.asset].kind, assetKind);
      assert.equal(scene.overlays[0].text, label);
      assert.equal(scene.overlays[0].t, 0);
    }
    assert.match(after.assets.launch.credit, /NASA.*Public domain/);
    assert.match(after.assets.bootprint.credit, /NASA.*Public domain/);
    assert.match(bootprint.overlays[0].subtitle, /AS11-40-5877/);
    assert.equal(after.assets["horizon-drift"].generated, true);
    assert.equal(after.assets["horizon-drift"].credit, null);
    assert.match(horizon.overlays[0].subtitle, /非历史影像/);
    const archiveIntent = { keyClaims: ["launch", "bootprint"] };
    assert.deepEqual(claimEvidenceGate(archiveIntent, c1.script, c1.after), []);
    cueShot(launch, c1.after.scenes[0], "liftoff", "launch");
    cueShot(bootprint, c1.after.scenes[1], "print", "bootprint");
    const tread = cueShot(bootprint, c1.after.scenes[1], "tread");
    const reveal = cueShot(horizon, c1.after.scenes[2], "horizon");
    assert.ok(tread.zoom > 1 && horizon.shots[0].zoom > reveal.zoom);
  }
});
