import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cubeTransform, isIdentityCube, parseCube } from "../shared/cube.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { loadSchema, validate } from "../cli/lib/core/schema.mjs";

const makeCube = (size, map) => `LUT_3D_SIZE ${size}\n${Array.from({ length: size ** 3 }, (_, i) =>
  map(i % size, Math.floor(i / size) % size, Math.floor(i / size ** 2)).join(" ")).join("\n")}`;
const identity = makeCube(2, (r, g, b) => [r, g, b]);

test("identity cubes are recognized and preserve all 8-bit samples and alpha", () => {
  const lut = parseCube(`\uFEFFTITLE "Identity # fixture" # comment\r\n${identity}`);
  assert.equal(isIdentityCube(lut), true);
  const bytes = Uint8ClampedArray.from({ length: 1024 }, (_, i) => i >> 2);
  const before = bytes.slice();
  cubeTransform(lut)(bytes);
  assert.deepEqual(bytes, before);
  for (const size of [17, 33]) {
    assert.equal(isIdentityCube(parseCube(makeCube(size, (...rgb) => rgb.map((v) => (v / (size - 1)).toFixed(8))))), true);
  }
});

test("cube color chart checks red-fastest axis order, trilinear interpolation, domains and alpha", () => {
  const lut = parseCube(`DOMAIN_MIN 0 .25 0\nDOMAIN_MAX 1 .75 1\n${makeCube(2, (r, g, b) => [g * b, 1 - r, r * b])}`);
  assert.equal(isIdentityCube(lut), false);
  const chart = Uint8ClampedArray.from([255, 0, 255, 255, 0, 255, 255, 154, 128, 128, 128, 99, 9, 7, 3, 0]);
  cubeTransform(lut)(chart);
  assert.deepEqual([...chart], [0, 0, 255, 255, 255, 255, 0, 154, 65, 127, 64, 99, 9, 7, 3, 0]);
});

test("cube rejects unsupported sizes, bad rows, extra headers and out-of-range data", () => {
  for (const [text, message] of [
    [identity.replace("SIZE 2", "SIZE 34"), /from 2 to 33/],
    [identity.replace("SIZE 2", "SIZE 2.0"), /integer/],
    [identity.replace(/\n[^\n]+$/, ""), /exactly 8 RGB rows, got 7/],
    [`${identity}\n0 0 0`, /line 10: expected exactly 8/],
    [identity.replace("0 0 0", "0x0 0 0"), /line 2: expected an RGB triple/],
    [identity.replace("0 0 0", "NaN 0 0"), /line 2: expected an RGB triple/],
    [identity.replace("0 0 0", "1e999 0 0"), /finite and in/],
    [identity.replace("0 0 0", "-0.1 0 0"), /finite and in/],
    [`DOMAIN_MAX 1.1 1 1\n${identity}`, /domain endpoints/],
    [`DOMAIN_MAX 0 1 1\n${identity}`, /DOMAIN_MIN must be below/],
    [`DOMAIN_MIN 0 0 0\nDOMAIN_MIN 0 0 0\n${identity}`, /duplicate DOMAIN_MIN/],
    [`LUT_1D_SIZE 2\n${identity}`, /supported 3D/],
  ]) assert.throws(() => parseCube(text), message);
});

test("asset schema requires a local cube and provenance, or explicit false", () => {
  const schema = loadSchema("assets");
  const spec = { file: "luts/look.cube", license: "project-owned", source: "test fixture" };
  const check = (lut) => validate(schema, { items: [{ id: "shot", lut }] });
  assert.deepEqual(check(spec), []);
  assert.deepEqual(check(false), []);
  for (const lut of [{ ...spec, file: "https://example.test/look.cube" }, { ...spec, file: "luts/../look.cube" }, { ...spec, license: " " }, { ...spec, source: undefined }, { ...spec, enabled: false }]) assert.notDeepEqual(check(lut), []);
});

test("timeline compiles opted-in LUT once, records identity and provenance, and reports missing or malformed files", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-cube-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "public", "luts", "look.cube");
  mkdirSync(join(root, "public", "luts"), { recursive: true });
  writeFileSync(join(root, "public", "shot.png"), "");
  const spec = { file: "luts/look.cube", license: "project-owned", source: "test fixture" };
  const compile = (lut) => compileTimeline({
    config: {}, root,
    script: { scenes: [{ id: "one" }, { id: "two" }] },
    storyboard: { scenes: ["one", "two"].map((id) => ({ id, type: "media", duration: 1, props: { asset: "shot" } })) },
    assets: { items: [{ id: "shot", kind: "image", file: "shot.png", lut }] },
  });
  const legacy = compile(undefined);
  assert.deepEqual(legacy.errors, []);
  assert.deepEqual(compile(false), legacy);
  assert.deepEqual(compile(spec).errors, ['asset "shot": LUT public/luts/look.cube: file missing']);
  symlinkSync(import.meta.filename, path);
  assert.match(compile(spec).errors[0], /outside the project/);
  rmSync(path);
  writeFileSync(path, "not a cube");
  assert.match(compile(spec).errors[0], /asset "shot".*line 1/);
  writeFileSync(path, identity);
  const { timeline, errors } = compile(spec);
  assert.deepEqual(errors, []);
  const { lut, ...media } = timeline.assets.shot;
  assert.deepEqual(media, legacy.timeline.assets.shot);
  assert.deepEqual(lut, { ...spec, sha256: lut.sha256, cube: null });
  assert.match(lut.sha256, /^[\da-f]{64}$/);
  assert.deepEqual({ ...timeline, assets: { shot: media } }, legacy.timeline);
});
