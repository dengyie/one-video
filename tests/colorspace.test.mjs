import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COLOR_SPACES, colorSpaceMatrix, colorSpaceTransform, isWorkingSpace, srgbDecode, srgbEncode } from "../shared/colorspace.mjs";
import { parseCube } from "../shared/cube.mjs";
import { mediaColorTransform, needsMediaColor, webglLimitReason } from "../shared/media-color.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { loadSchema, validate } from "../cli/lib/core/schema.mjs";

// Published linear-light conversions to BT.709 primaries (SMPTE RP 177 derivation, 4 decimals).
const PUBLISHED = {
  "display-p3": [1.2249, -0.2247, 0, -0.0420, 1.0419, 0, -0.0197, -0.0786, 1.0979],
  rec2020: [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187],
};
const reference = (space, [r, g, b]) => {
  const m = PUBLISHED[space];
  const lin = [r, g, b].map((v) => srgbDecode(v / 255));
  return [0, 1, 2].map((row) => Math.round(255 * srgbEncode(Math.min(1, Math.max(0, m[3 * row] * lin[0] + m[3 * row + 1] * lin[1] + m[3 * row + 2] * lin[2])))));
};
const run = (transform, colors) => {
  const rgba = Uint8ClampedArray.from(colors.flatMap((c) => [...c, 255]));
  transform(rgba);
  return colors.map((_, i) => [...rgba.subarray(4 * i, 4 * i + 3)]);
};

test("color space matrices match the published primaries conversions and the working space needs none", () => {
  assert.deepEqual(COLOR_SPACES, ["srgb", "rec709", "display-p3", "rec2020"]);
  for (const space of [undefined, "srgb", "rec709"]) {
    assert.equal(isWorkingSpace(space), true);
    assert.equal(colorSpaceMatrix(space), null);
    assert.equal(colorSpaceTransform(space), null);
  }
  for (const [space, expected] of Object.entries(PUBLISHED)) {
    colorSpaceMatrix(space).forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 6e-4, `${space}[${i}] ${v} ≉ ${expected[i]}`));
    // White and every neutral stay neutral: each row sums to 1 under the shared D65 white.
    for (let row = 0; row < 3; row++) assert.ok(Math.abs(colorSpaceMatrix(space).slice(3 * row, 3 * row + 3).reduce((a, b) => a + b) - 1) < 1e-12);
  }
  assert.throws(() => colorSpaceMatrix("aces"), /unsupported color space "aces"/);
  for (const v of [0, 0.002, 0.04, 0.2, 0.5, 1]) assert.ok(Math.abs(srgbEncode(srgbDecode(v)) - v) < 1e-12);
});

test("known inputs convert to fixed sRGB outputs, clip out-of-gamut channels, and keep alpha", () => {
  const colors = [[200, 60, 32], [40, 90, 160], [52, 180, 80], [184, 184, 184], [255, 0, 0], [0, 255, 0], [0, 0, 0], [255, 255, 255]];
  const fixed = {
    "display-p3": [[217, 42, 3], [10, 91, 165], [0, 183, 64], [184, 184, 184], [255, 0, 0], [0, 255, 0], [0, 0, 0], [255, 255, 255]],
    rec2020: [[247, 0, 4], [0, 93, 166], [0, 190, 59], [184, 184, 184], [255, 0, 0], [0, 255, 0], [0, 0, 0], [255, 255, 255]],
  };
  for (const space of Object.keys(fixed)) {
    const out = run(colorSpaceTransform(space), colors);
    assert.deepEqual(out, fixed[space], space);
    out.forEach((c, i) => c.forEach((v, k) => assert.ok(Math.abs(v - reference(space, colors[i])[k]) <= 1, `${space} ${colors[i]} → ${c}`)));
  }
  const rgba = Uint8ClampedArray.from([200, 60, 32, 128, 200, 60, 32, 0]);
  colorSpaceTransform("display-p3")(rgba);
  assert.deepEqual([...rgba], [217, 42, 3, 128, 200, 60, 32, 0]);
});

test("the CPU media color path is deterministic and runs the input space before the LUT", () => {
  const bytes = Uint8ClampedArray.from({ length: 4 * 4096 }, (_, i) => (i % 4 === 3 ? 255 : (i * 2654435761) >>> 24));
  const once = bytes.slice(), twice = bytes.slice();
  mediaColorTransform({ colorSpace: "rec2020" })(once);
  mediaColorTransform({ colorSpace: "rec2020" })(twice);
  assert.deepEqual(once, twice);
  assert.notDeepEqual(once, bytes);
  const warm = parseCube(`LUT_3D_SIZE 2\n${[[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]].map(([r, g, b]) => `${0.1 + r * 0.9} ${g} ${b * 0.75}`).join("\n")}`);
  const [p3] = run(colorSpaceTransform("display-p3"), [[200, 60, 32]]);
  assert.deepEqual(run(mediaColorTransform({ colorSpace: "display-p3", cube: warm }), [[200, 60, 32]]), [[Math.round(25.5 + p3[0] * 0.9), p3[1], Math.round(p3[2] * 0.75)]]);
  assert.equal(mediaColorTransform({}), null);
  assert.equal(mediaColorTransform({ colorSpace: "srgb", cube: null }), null);
  assert.equal(needsMediaColor({ colorSpace: "rec709" }), false);
  assert.equal(needsMediaColor({ colorSpace: "rec2020" }), true);
  assert.equal(needsMediaColor({ cube: warm }), true);
});

test("WebGL limits name why a frame falls back to the CPU", () => {
  const caps = { maxTextureSize: 4096, max3dTextureSize: 256 };
  assert.equal(webglLimitReason({ ...caps, width: 3840, height: 2160, lutSize: 33 }), null);
  assert.equal(webglLimitReason({ ...caps, width: 3840, height: 2160 }), null);
  assert.equal(webglLimitReason({ ...caps, width: 8192, height: 4320 }), "frame 8192x4320 exceeds MAX_TEXTURE_SIZE 4096");
  assert.equal(webglLimitReason({ ...caps, max3dTextureSize: 16, width: 64, height: 64, lutSize: 33 }), "LUT size 33 exceeds MAX_3D_TEXTURE_SIZE 16");
});

test("schemas accept the SDR input spaces and the two backends, and reject HDR, log and ACES", () => {
  const assets = loadSchema("assets");
  for (const colorSpace of ["srgb", "rec709", "display-p3", "rec2020"]) assert.deepEqual(validate(assets, { items: [{ id: "shot", colorSpace }] }), []);
  for (const colorSpace of ["rec2020-pq", "hlg", "aces", "acescg", "slog3", ""]) assert.notDeepEqual(validate(assets, { items: [{ id: "shot", colorSpace }] }), []);
  const project = loadSchema("project");
  const base = { name: "t", title: "t", pipeline: "explainer", style: "default", aspect: "16:9" };
  for (const colorBackend of ["cpu", "webgl"]) assert.deepEqual(validate(project, { ...base, render: { colorBackend } }), []);
  assert.notDeepEqual(validate(project, { ...base, render: { colorBackend: "gpu" } }), []);
});

test("timeline carries only non-working input spaces and the opted-in WebGL backend", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-colorspace-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public"), { recursive: true });
  writeFileSync(join(root, "public", "shot.png"), "");
  const compile = (colorSpace, render) => compileTimeline({
    config: { ...(render && { render }) }, root,
    script: { scenes: [{ id: "one" }] },
    storyboard: { scenes: [{ id: "one", type: "media", duration: 1, props: { asset: "shot" } }] },
    assets: { items: [{ id: "shot", kind: "image", file: "shot.png", ...(colorSpace && { colorSpace }) }] },
  });
  const legacy = compile();
  assert.deepEqual(legacy.errors, []);
  for (const space of ["srgb", "rec709"]) assert.deepEqual(compile(space), legacy);
  assert.deepEqual(compile(undefined, { colorBackend: "cpu" }), legacy);
  const { timeline } = compile("display-p3", { colorBackend: "webgl" });
  const { colorSpace, ...media } = timeline.assets.shot;
  assert.equal(colorSpace, "display-p3");
  assert.deepEqual(media, legacy.timeline.assets.shot);
  const { colorBackend, ...rest } = timeline;
  assert.equal(colorBackend, "webgl");
  assert.deepEqual({ ...rest, assets: { shot: media } }, legacy.timeline);
});
