// @ts-check

/** @typedef {{ size: number, min: number[], max: number[], values: number[] }} Cube */

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** @param {unknown} file @returns {file is string} */
export const isCubePath = (file) => typeof file === "string" && /^luts\/(?:[\w-]+\/)*[\w.-]+\.cube$/.test(file);

/** @param {string} text @returns {Cube} */
export function parseCube(text) {
  let size = 0;
  let min = [0, 0, 0], max = [1, 1, 1];
  /** @type {number[]} */
  const values = [];
  const seen = new Set();
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const fail = (/** @type {string} */ msg) => new Error(`line ${i + 1}: ${msg}`);
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [head, ...args] = line.split("#", 1)[0].trim().split(/\s+/);
    if (["TITLE", "LUT_3D_SIZE", "DOMAIN_MIN", "DOMAIN_MAX"].includes(head)) {
      if (values.length || seen.has(head)) throw fail(`unexpected or duplicate ${head}`);
      seen.add(head);
      if (head === "TITLE") {
        if (!/^TITLE\s+"[^"]*"\s*(?:#.*)?$/.test(line)) throw fail("malformed TITLE");
        continue;
      }
      if (head === "LUT_3D_SIZE") {
        size = Number(args[0]);
        if (args.length !== 1 || !/^\d+$/.test(args[0]) || size < 2 || size > 33) {
          throw fail("LUT_3D_SIZE must be an integer from 2 to 33");
        }
        continue;
      }
    }
    const isDomain = head === "DOMAIN_MIN" || head === "DOMAIN_MAX";
    const tokens = isDomain ? args : [head, ...args];
    if (tokens.length !== 3 || !tokens.every((v) => decimal.test(v))) throw fail("expected an RGB triple or supported 3D .cube header");
    const rgb = tokens.map(Number);
    if (!rgb.every((v) => v >= 0 && v <= 1)) throw fail("RGB values and domain endpoints must be finite and in [0,1]");
    if (head === "DOMAIN_MIN") min = rgb;
    else if (head === "DOMAIN_MAX") max = rgb;
    else {
      if (!size) throw fail("expected LUT_3D_SIZE before RGB values");
      if (values.length === size ** 3 * 3) throw fail(`expected exactly ${size ** 3} RGB rows`);
      values.push(...rgb);
    }
  }
  if (!size) throw new Error("missing LUT_3D_SIZE");
  if (!min.every((v, i) => v < max[i])) throw new Error("DOMAIN_MIN must be below DOMAIN_MAX on every axis");
  if (values.length !== size ** 3 * 3) throw new Error(`expected exactly ${size ** 3} RGB rows, got ${values.length / 3}`);
  return { size, min, max, values };
}

/** @param {Cube} cube */
export function isIdentityCube({ size, min, max, values }) {
  if (!min.every((v) => v === 0) || !max.every((v) => v === 1)) return false;
  for (let i = 0; i < size ** 3; i++) {
    const rgb = [i % size, Math.floor(i / size) % size, Math.floor(i / size ** 2)];
    if (!rgb.every((v, c) => Math.abs(values[3 * i + c] - v / (size - 1)) <= 1e-8)) return false;
  }
  return true;
}

const lerp = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ t) => a + (b - a) * t;

/** @param {Cube} cube */
export function cubeTransform({ size, min, max, values }) {
  const steps = [3, size * 3, size ** 2 * 3];
  const [r, g, b] = steps.map((stride, c) => Array.from({ length: 256 }, (_, byte) => {
    const p = Math.max(0, Math.min(1, (byte / 255 - min[c]) / (max[c] - min[c]))) * (size - 1);
    const i = Math.min(Math.floor(p), size - 2);
    return { offset: i * stride, t: p - i };
  }));
  const [rs, gs, bs] = steps;
  return (/** @type {Uint8ClampedArray} */ rgba) => {
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0) continue;
      const x = r[rgba[i]], y = g[rgba[i + 1]], z = b[rgba[i + 2]];
      const base = x.offset + y.offset + z.offset;
      for (let c = 0; c < 3; c++) {
        const j = base + c;
        const near = lerp(lerp(values[j], values[j + rs], x.t), lerp(values[j + gs], values[j + gs + rs], x.t), y.t);
        const far = lerp(lerp(values[j + bs], values[j + bs + rs], x.t), lerp(values[j + bs + gs], values[j + bs + gs + rs], x.t), y.t);
        rgba[i + c] = Math.round(255 * lerp(near, far, z.t));
      }
    }
  };
}
