import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { compileShotSourceTrack, createShotSourceResolver, shotSourceRequests } from "../cli/lib/assets/shot-sources.mjs";
import { shotSourceProviders } from "../cli/lib/assets/shot-source-providers.mjs";
import { checkProject } from "../cli/lib/review/check.mjs";
import { schemaGate } from "../cli/lib/review/gates.mjs";
import { compileShots } from "../cli/lib/timeline/shots.mjs";
import { sourceShotAt } from "../shared/media-timing.mjs";

const config = { name: "prism", title: "Prism", pipeline: "documentary", style: "paper-documentary", aspect: "16:9", fiction: true };
const script = { title: "Prism", scenes: [{ id: "prism" }] };
const board = (...shots) => ({ scenes: [{ id: "prism", type: "footage", duration: 3, shots }] });
const asset = { id: "local", file: "assets/local.jpg", kind: "image", license: "own" };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "onevideo-shot-sources-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public", "assets"), { recursive: true });
  return root;
}

function mockMedia(file, author) {
  return async ({ dir }) => {
    writeFileSync(join(dir, file), author);
    return { file, author, width: 1920, height: 1080 };
  };
}

test("shot sources honor precedence and reuse a provider's on-disk cache without network", async (t) => {
  const root = fixture(t);
  writeFileSync(join(root, "public", asset.file), "local");
  const assets = { items: [asset] };
  const calls = [];
  const providers = {
    "ai-image": [{ id: "image-v1", kind: "image", async generate(input) {
      calls.push(["image", input.prompt]);
      if (input.prompt === "video only") throw new Error("image failure");
      return mockMedia("assets/media.jpg", "image-v1")(input);
    } }],
    "ai-video": [{ id: "video-v1", kind: "video", async generate(input) {
      calls.push(["video", input.prompt]);
      return mockMedia("assets/media.mp4", "video-v1")(input);
    } }],
  };
  const makeResolver = (registry = providers) => createShotSourceResolver({ root, assets, providers: registry });
  const { requests } = shotSourceRequests(board(
    { at: 0, visualSource: { footage: "local", prompt: "unused" } },
    { at: 1, visualSource: { footage: "missing", prompt: "picture" } },
    { at: 2, visualSource: { footage: "not-fetched", prompt: "video only" } },
    { at: 2.5, visualSource: { footage: "local", prompt: "picture", order: ["ai-image"] } },
  ), config);
  const resolver = makeResolver();
  const results = [];
  for (const request of requests) results.push(await resolver.prepare(request));
  assert.deepEqual(results.map((r) => r.source), ["footage", "ai-image", "ai-video", "ai-image"]);
  assert.deepEqual(calls, [["image", "picture"], ["image", "video only"], ["video", "video only"]]);
  assert.equal(results[1].asset.id, results[3].asset.id);
  assert.deepEqual(makeResolver().lookup(requests[1]), { source: "ai-image", asset: results[1].asset });
  assert.equal(makeResolver().lookup({ ...requests[1], prompt: "changed" }), null);
  assert.equal(makeResolver({ ...providers, "ai-image": [{ ...providers["ai-image"][0], id: "image-v2" }] }).lookup(requests[1]), null);
  assert.equal(makeResolver().lookup(requests[2]).asset.kind, "video");
});

test("shot source cache replaces missing media and reuses the repaired entry", async (t) => {
  const root = fixture(t);
  let calls = 0;
  const providers = { "ai-image": [{ id: "image-v1", kind: "image", async generate(input) {
    calls++;
    return mockMedia("assets/media.jpg", "image-v1")(input);
  } }] };
  const resolver = () => createShotSourceResolver({ root, providers });
  const request = { order: ["ai-image"], prompt: "prism" };
  const first = await resolver().prepare(request);
  rmSync(join(root, "public", first.asset.file));
  assert.deepEqual(await resolver().prepare(request), first);
  assert.deepEqual(await resolver().prepare(request), first);
  assert.equal(calls, 2);
});

test("failed regeneration leaves cached media with unreadable metadata in place", async (t) => {
  const root = fixture(t);
  const provider = { id: "image-v1", kind: "image", generate: mockMedia("assets/media.jpg", "original") };
  const resolver = () => createShotSourceResolver({ root, providers: { "ai-image": [provider] } });
  const request = { order: ["ai-image"], prompt: "prism" };
  const first = await resolver().prepare(request);
  const media = join(root, "public", first.asset.file);
  const metadata = join(dirname(media), "..", "asset.json");
  writeFileSync(metadata, "{");
  provider.generate = async () => { throw new Error("provider unavailable"); };
  const result = await resolver().prepare(request);
  assert.deepEqual(result.failures, ["image-v1: provider unavailable"]);
  assert.equal(readFileSync(media, "utf8"), "original");
  assert.equal(readFileSync(metadata, "utf8"), "{");
});

test("schema rejects malformed choices and the source gate rejects non-footage and drawn use", () => {
  assert.equal(schemaGate("project", { ...config, visualSources: { order: ["ai-video"] } }).length, 0);
  assert.ok(schemaGate("project", { ...config, visualSources: { order: ["remote"] } }).length);
  assert.ok(schemaGate("storyboard", board({ at: 0, visualSource: { prompt: " ", order: [] } })).length);
  assert.ok(schemaGate("storyboard", { scenes: [{ id: "prism", type: "footage" }] }).length);
  const storyboard = board({ at: 0, visualSource: {} });
  assert.equal(schemaGate("storyboard", storyboard).length, 0);
  assert.match(shotSourceRequests(storyboard, { ...config, drawn: true }).errors[0], /non-drawn/);
  assert.match(shotSourceRequests(storyboard, { ...config, visualSources: { order: ["footage", "footage"] } }).errors[0], /repeats/);
  assert.deepEqual(shotSourceRequests(storyboard, { ...config, visualSources: { order: ["ai-video"] } }).requests[0].order, ["ai-video"]);
  storyboard.scenes[0].type = "canvas";
  assert.match(shotSourceRequests(storyboard, config).errors[0], /requires a footage scene/);
});

test("beat snapping leaves a frame-zero source in place without scene alignment", () => {
  const ctx = { start: 2, duration: 3, fps: 30, beats: [2.1, 3.1], downbeats: [2.1, 3.1], snap: true };
  const selected = new Map([[0, { source: "footage", asset }], [1, { source: "footage", asset }]]);
  for (const at of [0, 0.01]) {
    const { shots, errors } = compileShots([{ at, visualSource: {} }, { at: 1, visualSource: {} }], ctx);
    assert.deepEqual(errors, []);
    const props = {};
    assert.equal(compileShotSourceTrack(shots, selected, ctx.fps, 90, props), null);
    assert.deepEqual(props.sourceShots.map(({ frame }) => frame), [0, 33]);
  }
});

test("pre-compose blocks exhausted chains and compiles exact source cuts once cached", async (t) => {
  const root = fixture(t);
  const storyboard = board({ at: 0, visualSource: { footage: "local" } }, { at: 1, visualSource: { footage: "pending", prompt: "picture" } });
  const assets = { items: [asset, { id: "pending", kind: "video", license: "own" }] };
  const plan = { storyboard, script, assets, timings: { scenes: {} } };
  writeFileSync(join(root, "public", asset.file), "local");
  const blocked = checkProject({ root, config }, { plan });
  assert.equal(blocked.timeline, null);
  assert.ok(blocked.errors.some(({ gate, msg }) => gate === "shot-sources" && /prism.*shots\[1\].*footage → ai-image → ai-video/.test(msg)));

  const providers = shotSourceProviders(config);
  providers["ai-image"][0].generate = mockMedia("assets/media.jpg", "mock-image");
  const resolver = createShotSourceResolver({ root, assets, providers });
  await resolver.prepare({ order: ["ai-image"], prompt: "picture" });
  const ready = checkProject({ root, config }, { plan });
  assert.deepEqual(ready.errors, []);
  const scene = ready.timeline.scenes[0];
  const track = scene.props.sourceShots;
  assert.equal(scene.props.asset, undefined);
  assert.deepEqual(track.map(({ frame, source }) => [frame, source]), [[0, "footage"], [30, "ai-image"]]);
  assert.equal(sourceShotAt(track, -2).asset, asset.id);
  assert.equal(sourceShotAt(track, 29).asset, asset.id);
  assert.equal(sourceShotAt(track, 30).asset, track[1].asset);
  assert.equal(scene.shots[1].cut, true);
  assert.equal(ready.timeline.assets[track[1].asset].generated, true);
  assert.equal(plan.storyboard.scenes[0].props, undefined);
});
