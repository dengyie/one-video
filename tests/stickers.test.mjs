import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assetSourceHash, prepareCutout } from "../cli/lib/assets/cutout.mjs";
import { layoutGate, schemaGate } from "../cli/lib/review/gates.mjs";
import { overlayProbeFrames } from "../cli/lib/review/probe.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { stickerMotionScale } from "../shared/sticker.mjs";
import { example } from "./helpers.mjs";

const cutout = { file: `assets/cutouts/${"a".repeat(64)}.png`, sourceHash: "b".repeat(64), width: 240, height: 180 };
const sticker = {
  type: "sticker", asset: "photo", x: 0.7, y: 0.4, size: 420, at: 0.8, duration: 1,
  outlineWidth: 10, outlineColor: "#fff", shadow: { color: "#8D396755", y: 9 },
  tags: ["游戏", "掌机"], stamp: { text: "交换成功", color: "#a22255", angle: -12 }, entry: "slap",
};

test("sticker schema accepts the style fields and requires a valid asset, outline, tags, stamp and entry", () => {
  const plan = (o) => ({ scenes: [{ id: "test", type: "kinetic", props: { lines: [{ text: "字幕" }] }, overlays: [o] }] });
  assert.deepEqual(schemaGate("storyboard", plan(sticker)), []);
  const { asset: _asset, ...assetless } = sticker;
  assert.notEqual(schemaGate("storyboard", plan(assetless)).length, 0);
  for (const o of [
    { outlineWidth: -1 }, { entry: "spin" }, { tags: ["  "] }, { shadow: true }, { stamp: { angle: 0 } },
  ]) assert.notEqual(schemaGate("storyboard", plan({ ...sticker, ...o })).length, 0);
  assert.deepEqual(schemaGate("assets", { items: [{ id: "photo", kind: "image", cutout }] }), []);
  assert.notEqual(schemaGate("assets", { items: [{ id: "photo", cutout: { ...cutout, file: "../cutout.png" } }] }).length, 0);
});

test("timeline resolves sticker timing and its PNG without changing the original image", (t) => {
  const ex = example();
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const png = join(ex.root, "public", cutout.file);
  mkdirSync(dirname(png), { recursive: true });
  writeFileSync(png, "");
  const storyboard = structuredClone(ex.storyboard);
  const asset = { ...ex.fetchedAssets.items[0], kind: "image", cutout: { ...cutout } };
  asset.cutout.sourceHash = assetSourceHash(join(ex.root, "public"), asset.file);
  storyboard.scenes[0].overlays = [{ ...sticker, asset: asset.id, aspects: { "16:9": { x: 0.68 } } }];
  const assets = { items: [asset, ...ex.fetchedAssets.items.slice(1)] };
  const { timeline, errors } = compileTimeline({ ...ex, storyboard, assets });
  assert.deepEqual(errors, []);
  assert.deepEqual(timeline.scenes[0].overlays[0], {
    ...Object.fromEntries(Object.entries(sticker).filter(([key]) => !["at", "duration"].includes(key))),
    asset: asset.id, x: 0.68, t: 0.8, end: 1.8,
    cutout: { src: cutout.file, width: cutout.width, height: cutout.height },
  });
  assert.equal(timeline.assets[asset.id].src, asset.file);
  assert.ok(!Object.hasOwn(storyboard.scenes[0].overlays[0], "cutout"));
  writeFileSync(join(ex.root, "public", asset.file), "changed source");
  assert.ok(compileTimeline({ ...ex, storyboard, assets }).errors.some((e) => /missing or stale cutout/.test(e)));
  delete asset.cutout;
  assert.ok(compileTimeline({ ...ex, storyboard, assets }).errors.some((e) => /sticker needs a prepared image cutout/.test(e)));
});

test("sticker's tags are included when checking caption clearance", () => {
  const o = { ...sticker, y: 0.78, size: 120, t: 0, end: 2, cutout: { src: cutout.file, width: 240, height: 180 } };
  const scene = { id: "s", type: "kinetic", start: 0, duration: 2, overlays: [o] };
  const tl = { width: 1920, height: 1080, scenes: [scene], captions: { items: [{ scene: "s", text: "字幕", start: 0, end: 2 }] } };
  const hasCaptionCollision = () => layoutGate(tl, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(hasCaptionCollision(), true);
  delete o.tags;
  assert.equal(hasCaptionCollision(), false);
});

test("a caption beside the art and above the tags does not collide with the sticker", () => {
  const o = { ...sticker, x: 0.56, y: 0.5, size: 360, stamp: undefined, t: 0, end: 2,
    cutout: { src: cutout.file, width: 50, height: 360 } };
  const scene = { id: "s", type: "kinetic", start: 0, duration: 2, overlays: [o] };
  const tl = { width: 1920, height: 1080, scenes: [scene], captions: { items: [{ scene: "s", text: "字幕", y: 0.45, start: 0, end: 2 }] } };
  assert.equal(layoutGate(tl, {}).some((i) => /caption band/.test(i.msg)), false);
});

test("a caption beside the art only collides with a stamp after its reveal", () => {
  const o = { ...sticker, x: 0.58, y: 0.5, size: 360, tags: [], t: 0, end: 2,
    cutout: { src: cutout.file, width: 50, height: 360 } };
  const scene = { id: "s", type: "kinetic", start: 0, duration: 2, overlays: [o] };
  const caption = { scene: "s", text: "字幕", y: 0.56, start: 0, end: 0.2 };
  const tl = { width: 1920, height: 1080, scenes: [scene], captions: { items: [caption] } };
  const hit = () => layoutGate(tl, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(hit(), false);
  caption.end = 0.3;
  assert.equal(hit(), true);
});

test("the rotated sticker tag row can enter a caption beside the art", () => {
  const o = { ...sticker, x: 0.56, y: 0.5, size: 360, stamp: undefined, entry: "none", rotate: 90, t: 0, end: 2,
    tags: ["标签一号", "标签二号", "标签三号"], cutout: { src: cutout.file, width: 360, height: 50 } };
  const scene = { id: "s", type: "kinetic", start: 0, duration: 2, overlays: [o] };
  const tl = { width: 1920, height: 1080, scenes: [scene], captions: { items: [{ scene: "s", text: "字幕", y: 0.6, start: 0, end: 2 }] } };
  const hit = () => layoutGate(tl, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(hit(), true);
  delete o.tags;
  assert.equal(hit(), false);
});

test("the stills probe samples a sticker during and after entry", () => {
  const scene = { from: 0, duration: 3, durationInFrames: 90, overlays: [{ ...sticker, t: 1, end: 3 }] };
  assert.deepEqual(overlayProbeFrames(scene, 30, []), [39, 60]);
});

test("a six-frame sticker fits the stamp impact and third tag reveal before its last frame", () => {
  const motionTime = (4 / 30) / stickerMotionScale(6 / 30);
  assert.ok(motionTime >= 0.24 + 0.14);
  assert.ok(motionTime >= 0.12 + 2 * 0.045 + 0.15);
  assert.equal(stickerMotionScale(1), 1);
});

const python = process.env.ONEVIDEO_PY ?? "python3";
const pillow = spawnSync(python, ["-c", "import PIL"]).status === 0;

test("offline flat cutout preserves enclosed subject detail and caches by bytes and recipe", { skip: !pillow && "optional Python Pillow runtime is not installed" }, async () => {
  const publicDir = mkdtempSync(join(tmpdir(), "onevideo-cutout-"));
  try {
    mkdirSync(join(publicDir, "assets"));
    const a = { id: "a", kind: "image", file: "assets/photo.png" };
    const source = join(publicDir, a.file);
    execFileSync(python, ["-c", `
from PIL import Image, ImageDraw
import sys
im = Image.new("RGB", (24, 24), "white")
d = ImageDraw.Draw(im)
d.ellipse((5, 6, 19, 18), fill="red")
d.point((12, 12), fill="white")
im.save(sys.argv[1])
`, source]);
    const first = await prepareCutout(a, { publicDir, python });
    assert.equal(first.cached, false);
    assert.deepEqual([first.cutout.width, first.cutout.height], [17, 15]);
    const output = join(publicDir, first.cutout.file);
    execFileSync(python, ["-c", `
from PIL import Image
import sys
im = Image.open(sys.argv[1])
assert im.getpixel((0, 0))[3] == 0
assert im.getpixel((8, 7)) == (255, 255, 255, 255)
`, output]);
    assert.deepEqual(await prepareCutout(a, { publicDir, python: "/unused-on-cache-hit" }), { ...first, cached: true });
    assert.notEqual((await prepareCutout(a, { publicDir, python, tolerance: 10 })).cutout.file, first.cutout.file);

    const original = readFileSync(source);
    execFileSync(python, ["-c", `
from PIL import Image
import sys
im = Image.open(sys.argv[1]).convert("RGBA")
im.putpixel((0, 0), (0, 0, 0, 0))
im.save(sys.argv[1])
`, source]);
    const alpha = await prepareCutout(a, { publicDir, python });
    assert.notEqual(alpha.cutout.file, first.cutout.file);
    assert.equal(alpha.cutout.width, 26);
    assert.notDeepEqual(readFileSync(source), original);
    writeFileSync(source, original);
    assert.equal((await prepareCutout(a, { publicDir, python })).cached, true);

    execFileSync(python, ["-c", `
from PIL import Image
import sys
im = Image.new("RGBA", (6, 6))
im.paste((255, 0, 0, 100), (1, 1, 5, 5))
im.save(sys.argv[1])
`, source]);
    const translucent = await prepareCutout(a, { publicDir, python });
    execFileSync(python, ["-c", `
from PIL import Image
import sys
assert Image.open(sys.argv[1]).getchannel("A").getextrema() == (0, 100)
`, join(publicDir, translucent.cutout.file)]);
  } finally {
    rmSync(publicDir, { recursive: true, force: true });
  }
});
