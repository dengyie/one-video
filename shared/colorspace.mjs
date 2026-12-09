// @ts-check

/** @typedef {"srgb" | "rec709" | "display-p3" | "rec2020"} ColorSpace */

/** Input spaces an asset may declare; `srgb` and `rec709` are the working space. */
export const COLOR_SPACES = Object.freeze(/** @type {ColorSpace[]} */ (["srgb", "rec709", "display-p3", "rec2020"]));

// CIE xy of the red, green and blue primaries; every space here is D65.
const PRIMARIES = {
  srgb: [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]],
  "display-p3": [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]],
  rec2020: [[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]],
};
const D65 = [0.3127, 0.329];

/** @param {unknown} space */
export const isWorkingSpace = (space) => space === undefined || space === "srgb" || space === "rec709";

/** @param {number[]} m 3×3 row-major */
function invert(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

/** @param {number[]} a @param {number[]} b */
const multiply = (a, b) => Array.from({ length: 9 }, (_, k) => {
  const r = Math.floor(k / 3), c = k % 3;
  return a[3 * r] * b[c] + a[3 * r + 1] * b[3 + c] + a[3 * r + 2] * b[6 + c];
});

/** RGB → XYZ for primaries normalized to the D65 white. @param {number[][]} xy */
function toXyz(xy) {
  const cols = xy.map(([x, y]) => [x / y, 1, (1 - x - y) / y]);
  const m = [0, 1, 2].flatMap((r) => cols.map((col) => col[r]));
  const [wx, wy] = D65;
  const w = [wx / wy, 1, (1 - wx - wy) / wy];
  const inv = invert(m);
  const s = [0, 1, 2].map((r) => inv[3 * r] * w[0] + inv[3 * r + 1] * w[1] + inv[3 * r + 2] * w[2]);
  return m.map((v, k) => v * s[k % 3]);
}

/**
 * Linear-light matrix from `space` primaries to the BT.709/sRGB working primaries (row-major), or
 * null for the working space itself.
 * @param {ColorSpace | undefined} space
 */
export function colorSpaceMatrix(space) {
  if (isWorkingSpace(space)) return null;
  const xy = PRIMARIES[/** @type {"display-p3" | "rec2020"} */ (space)];
  if (!xy) throw new Error(`unsupported color space "${space}" (expected ${COLOR_SPACES.join(", ")})`);
  return multiply(invert(toXyz(PRIMARIES.srgb)), toXyz(xy));
}

/** @param {number} v */
export const srgbDecode = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** @param {number} v */
export const srgbEncode = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/**
 * In-place RGBA8 converter from `space` to the working space: the transfer curve is kept, only the
 * primaries change, out-of-gamut values clip per channel, alpha and fully transparent pixels stay.
 * @param {ColorSpace | undefined} space
 */
export function colorSpaceTransform(space) {
  const m = colorSpaceMatrix(space);
  if (!m) return null;
  const linear = Float64Array.from({ length: 256 }, (_, byte) => srgbDecode(byte / 255));
  const unit = (/** @type {number} */ v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
  const encode = (/** @type {number} */ v) => Math.round(255 * srgbEncode(unit(v)));
  return (/** @type {Uint8ClampedArray} */ rgba) => {
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0) continue;
      const r = linear[rgba[i]], g = linear[rgba[i + 1]], b = linear[rgba[i + 2]];
      rgba[i] = encode(m[0] * r + m[1] * g + m[2] * b);
      rgba[i + 1] = encode(m[3] * r + m[4] * g + m[5] * b);
      rgba[i + 2] = encode(m[6] * r + m[7] * g + m[8] * b);
    }
  };
}
