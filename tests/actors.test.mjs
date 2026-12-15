import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actorsAt, actorPose, bounce, eyeOpacity, mouthAt } from "../shared/actors.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { screenEvents } from "../cli/lib/timeline/events.mjs";

const actor = (extra) => ({ id: "hero", kind: "character", x: 0.5, y: 0.5, size: 0.2, idle: false, actions: [], ...extra });
const compile = (actors, extra, inputs) => {
  const storyboard = { scenes: [{
    id: "intro", type: "title", duration: 4, props: { title: "Motion" }, cues: { hit: 1.07 }, actors, ...extra,
  }] };
  const result = compileTimeline({
    config: { fps: 30, beats: { bpm: 120, phase: 0 } },
    script: { scenes: [{ id: "intro", narration: "A step forward." }] }, storyboard,
    timings: { scenes: { intro: { duration: 1.5, lines: [{ text: "A step forward.", start: 0, end: 1.5 }] } } },
    ...inputs,
  });
  return { ...result, storyboard };
};

test("actor schema and compiler preserve ordered, beat-aligned scene-local actions", () => {
  const actors = [actor({ actions: [
    { type: "react", cue: "hit" }, { type: "point", at: 1.07, snap: false },
    { type: "look", at: { beat: 1, offset: 0.033 } }, { type: "walk" },
    { type: "hop", at: "forward", snap: false },
  ] })];
  const { storyboard, timeline, errors } = compile(actors);
  assert.deepEqual(validateNamed("storyboard", storyboard), []);
  assert.deepEqual(errors, []);
  const actions = timeline.scenes[0].actors[0].actions;
  assert.deepEqual(actions.map(({ type, t }) => [type, t]), [
    ["walk", 0], ["hop", 0.425], ["look", 0.533], ["react", 1], ["point", 1.07],
  ]);
  assert.ok(screenEvents(timeline).some(({ what, t }) => what === "prop" && t === 1.07));
  assert.deepEqual(timeline.accents, undefined);
  assert.deepEqual(timeline.sfx, []);
  assert.equal(compile(actors, { snap: false }).timeline.scenes[0].actors[0].actions.find((a) => a.type === "react").t, 1.07);
});

test("malformed actor declarations and unresolved references are rejected", () => {
  const { storyboard, errors } = compile([
    actor({ parent: "label", shape: "orb", actions: [{ type: "draw", cue: "missing" }, { type: "hop", at: 0.3, cue: "hit" }] }),
    actor({ id: "label", kind: "word", text: "词", parent: "hero" }),
    actor({ id: "badge", kind: "badge", parent: "missing", space: "screen" }),
    actor({ id: "badge", kind: "badge" }),
  ]);
  assert.ok(validateNamed("storyboard", storyboard).length > 0);
  for (const error of ["shape", "parenting cycle", "requires a icon", "unknown cue", "either at or cue", "unknown parent", "root actor", "duplicate actor"]) {
    assert.ok(errors.some((entry) => entry.includes(error)), error);
  }
});

test("narration-cued emotes layer gaze and follow-through over the character's held position", () => {
  const emote = { type: "emote", expression: "focus", direction: "left", at: "forward", snap: false, duration: 1 };
  const { storyboard, timeline, errors } = compile([actor({ actions: [emote] })]);
  assert.deepEqual(validateNamed("storyboard", storyboard), []);
  assert.deepEqual(errors, []);
  const [hero] = timeline.scenes[0].actors;
  assert.equal(hero.actions[0].t, 0.425);
  assert.equal(actorPose(hero, 0.4).focus, 0);
  const held = actorPose(hero, 0.85);
  assert.equal(held.focus, 1);
  assert.ok(held.look < 0 && held.follow !== 0);
  assert.equal(held.x, hero.x);
  assert.equal(actorPose(hero, 1.5).focus, 0);
  assert.ok(compile([actor({ actions: [{ type: "emote" }] })]).errors.some((x) => x.includes("requires an expression")));
  assert.ok(compile([actor({ kind: "prop", actions: [emote] })]).errors.some((x) => x.includes("requires a character")));
});

test("moving actors settle and children inherit placement regardless of draw order", () => {
  const root = actor({ x: 0.4, y: 0.5, space: "screen", actions: [{ type: "spin", t: 0, duration: 2 }] });
  const child = actor({ id: "tag", parent: "hero", x: 0.1, y: 0, kind: "word", text: "Go" });
  const states = actorsAt([child, root], 1, 1200, 800);
  assert.equal(states[0].space, "screen");
  assert.ok(Math.abs(states[0].matrix[4] - 360) < 1e-8);
  assert.ok(Math.abs(states[0].matrix[5] - 400) < 1e-8);
  assert.deepEqual(states, actorsAt([child, root], 1, 1200, 800));
  const hidden = actor({ actions: [{ type: "pop", t: 1, duration: 0.5 }] });
  assert.equal(actorsAt([child, hidden], 0, 1200, 800)[0].opacity, 0);
});

test("actor performance supports new emotes and beat-timed gestures that ease back to rest", () => {
  const expressions = ["thinking", "sad", "angry", "wink"];
  const actions = [
    { type: "wave", at: { beat: 1 }, direction: "left", duration: 1 },
    { type: "nod", at: 0.5, duration: 1 },
    { type: "shrug", at: 0.5, duration: 1 },
    ...expressions.map((expression) => ({ type: "emote", expression, direction: "left", at: 0.5, duration: 1 })),
  ];
  const { storyboard, timeline, errors } = compile([actor({ lipSync: true, actions })]);
  assert.deepEqual(validateNamed("storyboard", storyboard), []);
  assert.deepEqual(errors, []);
  const [hero] = timeline.scenes[0].actors;
  assert.ok(hero.actions.every(({ t }) => t === 0.5));
  const rest = actorPose(hero, 0.5), held = actorPose(hero, 0.95);
  assert.deepEqual(rest, actorPose(hero, 1.5));
  for (const expression of expressions) assert.equal(held[expression], 1);
  assert.equal(held.winkLeft, 1);
  assert.equal(held.winkRight, 0);
  assert.equal(held.waveLeft.lift, 1);
  assert.equal(held.waveRight.lift, 0);
  assert.equal(held.shrug, 1);
  assert.ok(Math.abs(held.nod) > 0.5);
  assert.ok(actorPose(hero, 0.6).shrug < 0.5);
  assert.ok(compile([actor({ kind: "prop", lipSync: true, actions: [{ type: "wave" }] })]).errors
    .some((entry) => entry.includes("lipSync requires a character")));
  assert.ok(validateNamed("storyboard", compile([actor({ actions: [{ type: "emote", expression: "unknown" }] })]).storyboard).length);
});

test("simultaneous left and right waves preserve both arms' lift and wrist motion", () => {
  const left = { type: "wave", t: 0, duration: 1, direction: "left" };
  const right = { ...left, direction: "right" };
  const hi = actorPose(actor({ actions: [left, right] }), 0.45);
  assert.deepEqual(hi.waveLeft, actorPose(actor({ actions: [left] }), 0.45).waveLeft);
  assert.deepEqual(hi.waveRight, actorPose(actor({ actions: [right] }), 0.45).waveRight);
  assert.equal(hi.waveLeft.lift, 1);
  assert.equal(hi.waveRight.lift, 1);
  assert.ok(Math.abs(hi.waveRight.wrist) > 0.5 && Math.abs(hi.waveLeft.wrist) > 0.5);
});

test("a wink stays asymmetric during held delight and eases back to two smiling eyes", () => {
  const hero = actor({ actions: [
    { type: "emote", expression: "delight", t: 0, duration: 3 },
    { type: "emote", expression: "wink", t: 0.8, duration: 1, direction: "left" },
  ] });
  const eyesAt = (t) => {
    const { delight, winkLeft, winkRight } = actorPose(hero, t);
    assert.equal(delight, 1);
    return [eyeOpacity(delight, winkLeft, winkRight), eyeOpacity(delight, winkRight, winkLeft)];
  };
  const closed = { open: 0, arc: 1 };
  assert.deepEqual(eyesAt(0.8), [closed, closed]);
  assert.deepEqual(eyesAt(1.25), [closed, { open: 1, arc: 0 }]);
  assert.ok(eyesAt(1.7)[1].open > 0 && eyesAt(1.7)[1].open < 1);
  assert.deepEqual(eyesAt(1.8), [closed, closed]);
});

test("lip sync uses the selected narration WAV at scene fps and preserves silent frames", (t) => {
  const root = mkdtempSync(join(tmpdir(), "onevideo-mouth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const samples = new Int16Array(3000 * 2);
  for (let i = 300; i < 2700; i++) {
    const level = i < 1200 ? 2000 : i < 1800 ? 0 : 8000;
    samples[2 * i] = level;
    samples[2 * i + 1] = -level;
  }
  writeWav(join(root, "public", "audio", "take.wav"), { samples, sampleRate: 3000, channels: 2 });
  const lines = [{ text: "First.", start: 0.1, end: 0.4 }, { text: "Second.", start: 0.6, end: 0.9 }];
  const timings = { scenes: { intro: { file: "audio/take.wav", duration: 1, lines } } };
  const inputs = { root, timings };
  const sceneWith = (actors, inputs) => compile(actors, {}, inputs).timeline.scenes[0];
  const speakers = [actor({ lipSync: true }), actor({ id: "listener" })];
  const track = sceneWith(speakers, inputs).mouthTrack;
  assert.equal(track.length, 30);
  assert.ok(mouthAt(track, 8) > 0);
  assert.ok(mouthAt(track, 22) > mouthAt(track, 8));
  for (const f of [-1, 0, 12, 17, 27, 46]) assert.equal(mouthAt(track, f), 0);
  assert.equal(sceneWith([actor({ lipSync: false })], inputs).mouthTrack, undefined);

  const estimated = sceneWith(speakers, { timings }).mouthTrack;
  assert.ok(estimated.slice(4, 12).some((opening) => opening > 0));
  assert.ok(estimated.slice(12, 18).every((opening) => opening === 0));
  assert.equal(mouthAt(estimated, 27), 0);
});

test("walk, hop, drop, reaction, icon draw and count sample stable frame states", () => {
  const a = (type, p, options) => actorPose(actor({ ...options, actions: [{ type, t: 1, duration: 1 }] }), 1 + p);
  assert.equal(a("walk", -1).x, 0.32);
  assert.equal(a("walk", 1).x, 0.5);
  assert.ok(a("hop", 0.5).y < a("hop", 1).y);
  assert.ok(a("throw", 0.5).y < a("hop", 0.5).y);
  assert.equal(a("drop", 1).y, 0.5);
  assert.ok(Math.abs(bounce(1 / 2.75) - 1) < 1e-8);
  assert.ok(bounce(0.55) < 1);
  assert.ok(a("react", 0.25).sx < 1);
  assert.ok(a("point", 0.5).point > 0.9);
  assert.equal(a("draw", -1, { kind: "icon" }).draw, 0);
  assert.equal(a("draw", 0.5, { kind: "icon" }).draw, 0.5);
  assert.equal(a("count", 0.5, { kind: "badge", value: 100 }).count, 88);
  assert.equal(a("count", 1, { kind: "badge", value: 100 }).count, 100);
});

test("a drawing icon and its descendants stay hidden until the first stroke", () => {
  const icon = actor({ id: "icon", kind: "icon", actions: [{ type: "draw", t: 1, duration: 1 }] });
  const tag = actor({ id: "tag", kind: "word", parent: icon.id });
  const nested = actor({ id: "nested", kind: "badge", parent: tag.id });
  const opacities = (t) => actorsAt([nested, tag, icon], t, 1200, 800).map(({ opacity }) => opacity);
  assert.deepEqual(opacities(0.9), [0, 0, 0]);
  assert.deepEqual(opacities(1), [0, 0, 0]);
  assert.deepEqual(opacities(1.1), [1, 1, 1]);
});
