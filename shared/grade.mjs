// @ts-check
import { rgbLuminance } from "./contrast.mjs";

/**
 * @typedef {Object} GradeSpec
 * @property {keyof typeof GRADE_PRESETS} [preset]
 * @property {number} [exposure]
 * @property {number} [contrast]
 * @property {number} [saturation]
 * @property {number} [temperature]
 * @property {number} [tint]
 * @property {number} [fade]
 */

export const GRADE_PRESETS = Object.freeze({
  none: Object.freeze({}),
  neutral: Object.freeze({ contrast: 0.05, saturation: -0.03 }),
  "archival-clean": Object.freeze({ contrast: 0.12, saturation: -0.18 }),
  "archival-warm": Object.freeze({ temperature: 0.18, saturation: -0.2, fade: 0.08 }),
  "archival-mono": Object.freeze({ contrast: 0.09, saturation: -1, fade: 0.04 }),
  "documentary-matte": Object.freeze({ contrast: -0.08, saturation: -0.08, fade: 0.07 }),
});

/** @type {Record<keyof Omit<GradeSpec, "preset">, [number, number]>} */
const limits = { exposure: [-0.5, 0.5], contrast: [-0.4, 0.4], saturation: [-1, 0.5], temperature: [-0.5, 0.5], tint: [-0.3, 0.3], fade: [0, 0.35] };

/**
 * @param {GradeSpec | false} [projectGrade]
 * @param {GradeSpec | false} [assetGrade]
 * @param {GradeSpec | false} [sceneGrade]
 * @returns {Omit<GradeSpec, "preset"> | null}
 */
export function resolveGrade(projectGrade, assetGrade, sceneGrade) {
  const layers = [projectGrade, assetGrade, sceneGrade];
  if (layers.some((grade) => grade === false || grade?.preset === "none")) return null;
  if (!layers.some(Boolean)) return null;
  /** @type {Omit<GradeSpec, "preset">} */
  const result = {};
  for (const grade of layers) {
    if (!grade) continue;
    const { preset, ...fields } = grade;
    const values = { ...(preset && GRADE_PRESETS[preset]), ...fields };
    for (const key of /** @type {(keyof typeof limits)[]} */ (Object.keys(limits))) {
      const value = values[key];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const [min, max] = limits[key];
      result[key] = Math.min(max, Math.max(min, value));
    }
  }
  return result;
}

/** @param {number} temperature @param {number} tint @param {number} fade */
function gradeWash(temperature, tint, fade) {
  const gain = 1 - fade;
  return {
    lift: fade * 0.24,
    red: gain * (1 + temperature * 0.25 + tint * 0.1),
    green: gain * (1 - tint * 0.2),
    blue: gain * (1 - temperature * 0.25 + tint * 0.1),
  };
}

/**
 * Approximate the grade on a luma-only sidecar sample using neutral RGB (Pillow's Rec. 601 weights).
 * @param {number} luma
 * @param {NonNullable<ReturnType<typeof resolveGrade>>} grade
 */
export function gradeLuma(luma, grade) {
  const { exposure = 0, contrast = 0, temperature = 0, tint = 0, fade = 0 } = grade;
  const unit = (/** @type {number} */ v) => Math.max(0, Math.min(1, v));
  const value = unit((unit(luma / 255 * (1 + exposure)) - 0.5) * (1 + contrast) + 0.5);
  const { lift, red, green, blue } = gradeWash(temperature, tint, fade);
  return 255 * (0.299 * unit(value * red + lift) + 0.587 * unit(value * green + lift) + 0.114 * unit(value * blue + lift));
}

/**
 * Relative luminance of an RGB byte sample after the media CSS grade and black dim layer.
 * @param {number} r @param {number} g @param {number} b
 * @param {ReturnType<typeof resolveGrade>} grade
 * @param {number} [transmission]
 */
export function gradeRgbLuminance(r, g, b, grade, transmission = 1) {
  if (grade) {
    const { exposure = 0, contrast = 0, saturation = 0, temperature = 0, tint = 0, fade = 0 } = grade;
    const unit = (/** @type {number} */ v) => Math.max(0, Math.min(1, v));
    const tone = (/** @type {number} */ v) => unit((unit(v / 255 * (1 + exposure)) - 0.5) * (1 + contrast) + 0.5);
    r = tone(r);
    g = tone(g);
    b = tone(b);
    const neutral = 0.213 * r + 0.715 * g + 0.072 * b;
    const saturate = (/** @type {number} */ v) => unit(v + (v - neutral) * saturation);
    const { lift, red, green, blue } = gradeWash(temperature, tint, fade);
    r = 255 * unit(saturate(r) * red + lift);
    g = 255 * unit(saturate(g) * green + lift);
    b = 255 * unit(saturate(b) * blue + lift);
  }
  return rgbLuminance(r * transmission, g * transmission, b * transmission);
}

/** @param {ReturnType<typeof resolveGrade>} grade */
export function gradeToMediaStyle(grade) {
  if (!grade) return {};
  const { exposure = 0, contrast = 0, saturation = 0, temperature = 0, tint = 0, fade = 0 } = grade;
  const parts = [];
  if (exposure) parts.push(`brightness(${1 + exposure})`);
  if (contrast) parts.push(`contrast(${1 + contrast})`);
  if (saturation) parts.push(`saturate(${1 + saturation})`);
  if (temperature || tint || fade) {
    // Bake the wash into the media pixels, preserving alpha at mattes and letterboxes.
    const { lift, red, green, blue } = gradeWash(temperature, tint, fade);
    const offset = lift.toFixed(5);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><filter id="grade" color-interpolation-filters="sRGB"><feColorMatrix values="${red.toFixed(5)} 0 0 0 ${offset} 0 ${green.toFixed(5)} 0 0 ${offset} 0 0 ${blue.toFixed(5)} 0 ${offset} 0 0 0 1 0"/></filter></svg>`;
    parts.push(`url("data:image/svg+xml,${encodeURIComponent(svg)}#grade")`);
  }
  return parts.length ? { filter: parts.join(" ") } : {};
}

/** @param {string} [gradeFilter] @param {number} [blurPx] */
export function combineMediaFilter(gradeFilter, blurPx = 0) {
  return [gradeFilter, blurPx > 0 ? `blur(${blurPx}px)` : undefined].filter(Boolean).join(" ") || undefined;
}
