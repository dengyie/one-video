import { test } from "node:test";
import assert from "node:assert/strict";
import { actorsAt, actorPose, bounce } from "../shared/actors.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { screenEvents } from "../cli/lib/timeline/events.mjs";

const actor = (extra) => ({ id: "hero", kind: "character", x: 0.5, y: 0.5, size: 0.2, idle: false, actions: [], ...extra });
const compile = (actors, extra) => {
  const storyboard = { scenes: [{
    id: "intro", type: "title", duration: 4, props: { title: "Motion" }, cues: { hit: 1.07 }, actors, ...extra,
  }] };
  const result = compileTimeline({
    config: { fps: 30, beats: { bpm: 120, phase: 0 } },
    script: { scenes: [{ id: "intro", narration: "A step forward." }] }, storyboard,
    timings: { scenes: { intro: { duration: 1.5, lines: [{ text: "A step forward.", start: 0, end: 1.5 }] } } },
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
