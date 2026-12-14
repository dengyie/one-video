import { test } from "node:test";
import assert from "node:assert/strict";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { effectAt } from "../shared/effects.mjs";
import { actorPose } from "../shared/actors.mjs";
import { farther, viewAt, WIDE } from "../shared/camera.mjs";

const effect = { id: "burst", kind: "burst", x: 0.3, y: 0.45, size: 0.3, color: "#ffda7a", duration: 0.5 };
const compile = (layers) => {
  const storyboard = { scenes: [{ id: "intro", type: "canvas", duration: 4, layers }] };
  const result = compileTimeline({ config: { fps: 30, beats: { bpm: 120, phase: 0 } }, script: { scenes: [{ id: "intro" }] }, storyboard });
  return { ...result, schemaErrors: validateNamed("storyboard", storyboard) };
};

test("scene layer options compile and beat-timed effects do not generate sound", () => {
  const layers = { content: { depth: 0.62 }, fx: { blend: "screen", effects: [{ ...effect, at: { beat: 3 } }] } };
  const { timeline, errors, schemaErrors } = compile(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(schemaErrors, []);
  assert.deepEqual(timeline.scenes[0].layers, { content: layers.content, fx: { blend: "screen", effects: [{ ...effect, t: 1.5 }] } });
  assert.deepEqual(timeline.sfx, []);
  assert.equal(compile(undefined).timeline.scenes[0].layers, undefined);
  assert.ok(compile({ fx: { effects: [effect, effect] } }).errors.some((x) => x.includes("duplicate id")));
  assert.ok(compile({ fx: { effects: [{ ...effect, cue: "missing" }] } }).errors.some((x) => x.includes("unknown cue")));
});

test("transition coverage follows the opaque background or full-frame content plane", () => {
  for (const [type, background, content, opaque, props] of [
    ["canvas", 1, 0.5, true],
    ["canvas", 0.5, 1, false],
    ["split", 0, 1, false, { left: { cue: "left" }, right: { cue: "right" } }],
    ["split", 0, 1, true, { mode: "pip", left: {}, right: {} }],
  ]) {
    const scenes = [
      { id: "out", type: "canvas", duration: 4 },
      { id: "in", type, props, duration: 4, enter: "fade", layers: { background: { opacity: background }, content: { opacity: content } } },
    ];
    const run = () => compileTimeline({
      config: { style: "playful-collage" },
      script: { scenes: scenes.map(({ id }) => ({ id })) }, storyboard: { scenes },
    }).timeline.scenes;
    const [out, incoming] = run();
    assert.equal(incoming.opaque, opaque, `${type} ${background} ${content}`);
    assert.equal(out.transitionOut.nextOpaque, opaque);
  }
});

test("the widest supported shot stays positively scaled at maximum depth", () => {
  const view = viewAt([{ t: 0, zoom: 0.5 }], 0);
  assert.deepEqual(farther(view, 0), WIDE);
  assert.deepEqual(farther(view, 1), view);
  assert.equal(farther(view, 2).zoom, 0.25);
  assert.equal(farther({ ...view, zoom: 0.75 }, 2).zoom, 0.5);
});

test("FX hand back bounded, deterministic, independently sampled particles", () => {
  const fx = { ...effect, t: 2 };
  assert.equal(effectAt(fx, 1.9), null);
  const sample = effectAt(fx, 2.25);
  assert.equal(sample.particles.length, 18);
  assert.equal(effectAt(fx, 2.5), null);
  assert.deepEqual(effectAt(fx, 2.25), sample);
  assert.notDeepEqual(effectAt({ ...fx, id: "other" }, 2.25).particles, sample.particles);
});

test("secondary rig axes have a deterministic phase offset and settle", () => {
  const actor = { id: "a", kind: "character", idle: false, x: 0.5, y: 0.5, size: 0.2, actions: [{ type: "walk", t: 1, duration: 1 }] };
  const mid = actorPose(actor, 1.25);
  assert.ok(Math.abs(mid.gait) < 1e-6 && Math.abs(mid.stride) > 0.5 && Math.abs(mid.follow) > 0.1);
  assert.equal(actorPose(actor, 2).follow, 0);
});
