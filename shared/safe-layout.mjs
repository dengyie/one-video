// @ts-check

import { textEms } from "./labels.mjs";
import { portraitBottomInset } from "./portrait.mjs";
import { captionRowWidth, wrapCaption } from "./captionwrap.mjs";
import { captionBand, seenBox } from "./camera.mjs";
import { meets } from "./boxes.mjs";

/** @param {number} height @param {number} u @param {boolean} portrait */
export const deviceViewportHeight = (height, u, portrait) => height - (portrait ? 390 : 220) * u;

/** Lower-third metrics in short-edge units, shared by the renderer and the pre-render layout gate. */
export const LOWER_THIRD = { bar: 10, padX: 28, padY: 14, title: 44, subtitle: 28, gap: 4, radius: 10, lineHeight: 1.45 };

/** Lower-third box in screen fractions, anchored at its top-left (x, y) like the renderer.
 * @param {{text?: string, subtitle?: string, x?: number, y?: number}} o @param {number} width @param {number} height
 * @returns {[number, number, number, number]} */
export function lowerThirdBox(o, width, height) {
  const u = Math.min(width, height) / 1080, m = LOWER_THIRD;
  const text = Math.max(textEms(o.text ?? "") * m.title, o.subtitle ? textEms(o.subtitle) * m.subtitle : 0);
  const w = (m.bar + 2 * m.padX + text) * u / width;
  const h = (2 * m.padY + m.title * m.lineHeight + (o.subtitle ? m.gap + m.subtitle * m.lineHeight : 0)) * u / height;
  const x = o.x ?? 0.06, y = o.y ?? 0.72;
  return [x, y, x + w, y + h];
}

/** @param {boolean} portrait */
const captionWidth = (portrait) => portrait ? 0.88 : 0.8;

/** @param {number} height @param {number} u @param {boolean} portrait */
export const deviceCaptionSlot = (height, u, portrait) => ({
  top: deviceViewportHeight(height, u, portrait) + 8 * u,
  bottom: 14 * u,
  width: captionWidth(portrait),
});

const CAPTION_PLATES = {
  default: { padX: 28, padY: 10, radius: 12, shadow: [1, 2, 0.9], top: 46, bottom: 46, opacity: null },
  "documentary-bar": { padX: 36, padY: 14, radius: 8, shadow: [1, 3, 0.9], top: 58, bottom: 58, opacity: 0.91 },
  "clean-lower": { padX: 20, padY: 7, radius: 4, shadow: [1, 2, 0.85], top: 28, bottom: 28, opacity: 0.84 },
  "archive-strip": { padX: 30, padY: 8, radius: 0, shadow: [1, 1, 0.8], top: 76, bottom: 76, opacity: 0.94 },
};

/** @typedef {keyof typeof CAPTION_PLATES} CaptionPreset */

/** @param {CaptionPreset} [preset] */
const captionPlate = (preset = "default") => Object.hasOwn(CAPTION_PLATES, preset) ? CAPTION_PLATES[preset] : CAPTION_PLATES.default;

/** Opt-in gradient fill for the plate presets: a cool-to-warm dark wash under a thin archival accent rule.
 * The darkest and lightest stops keep the solid plate's opacity, so ink contrast and geometry stay the same.
 * @param {number} u @param {number} opacity */
const gradientPlate = (u, opacity) => ({
  background: `linear-gradient(90deg, #d9a441, #6fb0c4) top / 100% ${3 * u}px no-repeat, `
    + `linear-gradient(100deg, rgba(14,34,62,${opacity}) 0%, rgba(12,12,16,${opacity}) 50%, rgba(58,36,14,${opacity}) 100%)`,
  color: "#fff",
});

/** Lightest gradient stop, for exports that can only draw a solid plate. */
export const CAPTION_GRADIENT_SOLID = [58, 36, 14];

/** @param {number} u @param {boolean} portrait @param {CaptionPreset} [preset] @param {boolean} [gradient] */
export function captionPlateMetrics(u, portrait, preset, gradient = false) {
  const { padX, padY, radius, shadow: [shadowY, blur, alpha], opacity } = captionPlate(preset);
  const graded = gradient && opacity !== null;
  return {
    fontSize: (portrait ? 54 : 42) * u,
    lineHeight: 1.35,
    padX: padX * u,
    padY: padY * u,
    letterSpacing: 0.5 * u,
    borderRadius: radius * u,
    textShadow: `0 ${shadowY * u}px ${blur * u}px rgba(0,0,0,${alpha})`,
    plate: opacity === null ? undefined : graded ? gradientPlate(u, opacity) : { background: `rgba(0,0,0,${opacity})`, color: "#fff" },
    highlight: opacity === null ? undefined : "#ffdf77",
    ...(graded && { solidPlate: { rgb: CAPTION_GRADIENT_SOLID, opacity } }),
  };
}

/** @param {number} height @param {number} u @param {boolean} portrait
 * @param {{top?: boolean, y?: number}} item @param {CaptionPreset} [preset] */
export function captionAnchor(height, u, portrait, item, preset) {
  const { top, bottom } = captionPlate(preset);
  if (item.y !== undefined) return { top: item.y * height };
  if (item.top) return { top: (top + (portrait ? 174 : 0)) * u };
  return { bottom: (bottom + (portrait ? 254 : 0)) * u };
}

/** Authored caption plate in screen fractions. Glyph widths and line breaks are estimated for the
 * pre-render gate; the line height and padding are the renderer's.
 * @param {string} text @param {number} y @param {number} width @param {number} height
 * @param {boolean} portrait @param {CaptionPreset} [preset] @param {"smart"} [wrap] @param {boolean} [preserveBreaks]
 * @returns {[number, number, number, number]} */
export function authoredCaptionBox(text, y, width, height, portrait, preset, wrap, preserveBreaks = false) {
  const { fontSize, lineHeight, padX, padY, letterSpacing } = captionPlateMetrics(Math.min(width, height) / 1080, portrait, preset);
  const limit = width * captionWidth(portrait) - 2 * padX;
  if (wrap === "smart") {
    const rows = wrapCaption(text, limit, fontSize, letterSpacing, preserveBreaks);
    const widest = Math.max(...rows.map((row) => captionRowWidth(row.text.trim(), fontSize, letterSpacing)));
    const half = (Math.min(limit, widest) + 2 * padX) / width / 2;
    return [0.5 - half, y, 0.5 + half, y + (rows.length * fontSize * lineHeight + 2 * padY) / height];
  }
  if (preserveBreaks) {
    let rows = 0, widest = 0;
    const space = 0.28 * fontSize + letterSpacing;
    for (const line of text.split("\n")) {
      rows++;
      let row = 0;
      const tokens = line.replace(/[ \t]+$/u, "").match(/[ \t]|[\u2e80-\uffef]|[^\s\u2e80-\uffef]+|[^\S \t]/gu) ?? [];
      for (const token of tokens.flatMap((run) => run.split(/(?<=[\p{L}\p{N}][-\u2010])(?=[\p{L}\p{N}])/u))) {
        if (token === " " || token === "\t") {
          row += token === " " ? space : 8 * space - row % (8 * space);
          continue;
        }
        const advance = [...token].reduce((sum, glyph) => {
          const ems = /^[ilI.,:;!'|`]$/u.test(glyph) ? 0.3 : /^[MWmw@]$/u.test(glyph) ? 0.9 : textEms(glyph);
          return sum + ems * fontSize + letterSpacing;
        }, 0);
        if (row && row + advance > limit) {
          rows++;
          widest = limit;
          row = 0;
        }
        row += advance;
        if (limit > 0 && row > limit) {
          const extra = Math.ceil(row / limit) - 1;
          rows += extra;
          widest = limit;
          row -= extra * limit;
        }
      }
      widest = Math.max(widest, row);
    }
    const half = (Math.min(limit, widest) + 2 * padX) / width / 2;
    return [0.5 - half, y, 0.5 + half, y + (rows * fontSize * lineHeight + 2 * padY) / height];
  }
  let rows = 1, row = 0, space = 0;
  const tokens = text.trim().match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+|\s+/gu) ?? [];
  for (const token of tokens.flatMap((run) => run.split(/(?<=[\p{L}\p{N}][-\u2010])(?=[\p{L}\p{N}])/u))) {
    const advance = textEms(token) * fontSize + [...token].length * letterSpacing;
    if (!token.trim()) { space = advance; continue; }
    if (row && row + space + advance > limit) { rows++; row = 0; }
    row += (row ? space : 0) + advance;
    space = 0;
  }
  const half = ((rows > 1 ? limit : Math.min(limit, row)) + 2 * padX) / width / 2;
  return [0.5 - half, y, 0.5 + half, y + (rows * fontSize * lineHeight + 2 * padY) / height];
}

/** @param {{text: string, top?: boolean, y?: number, externalCue?: number}} item @param {number} width
 * @param {number} height @param {boolean} portrait @param {CaptionPreset} [preset] @param {"smart"} [wrap]
 * @returns {[number, number, number, number]} */
export function presetCaptionBox(item, width, height, portrait, preset, wrap) {
  const { top, bottom } = captionAnchor(height, Math.min(width, height) / 1080, portrait, item, preset);
  const [left, , right, plateHeight] = authoredCaptionBox(item.text, 0, width, height, portrait, preset, wrap, item.externalCue !== undefined);
  const y = top !== undefined ? top / height : 1 - (bottom ?? 0) / height - plateHeight;
  return [left, y, right, y + plateHeight];
}

/** @param {number} u @param {boolean} portrait */
export function translationMetrics(u, portrait) {
  return { fontSize: (portrait ? 40 : 32) * u, gap: 6 * u, lineHeight: 1.25 };
}

/** @param {{text: string, top?: boolean, y?: number, externalCue?: number, pages?: {text: string}[], translation?: {rows?: string[]}}} item @param {number} width
 * @param {number} height @param {boolean} portrait @param {CaptionPreset} [preset] @param {"smart"} [wrap]
 * @param {boolean} [showSource] @returns {[number, number, number, number]} */
export function hardCaptionBox(item, width, height, portrait, preset, wrap, showSource = true) {
  const rows = item.translation?.rows;
  if (!rows?.length) return presetCaptionBox(item, width, height, portrait, preset, wrap);
  const u = Math.min(width, height) / 1080;
  const { padX, padY, letterSpacing } = captionPlateMetrics(u, portrait, preset);
  const { fontSize, gap, lineHeight } = translationMetrics(u, portrait);
  const sourceBoxes = showSource ? (item.pages?.length ? item.pages : [item])
    .map(({ text }) => authoredCaptionBox(text, 0, width, height, portrait, preset, wrap, item.externalCue !== undefined)) : [];
  const sourceHalf = Math.max(0, ...sourceBoxes.map(([left, , right]) => (right - left) / 2));
  const sourceHeight = Math.max(2 * padY / height, ...sourceBoxes.map(([, , , bottom]) => bottom));
  const translatedWidth = Math.max(...rows.map((row) => captionRowWidth(row, fontSize, letterSpacing)));
  const half = Math.max(sourceHalf, (translatedWidth + 2 * padX) / (2 * width));
  const plateHeight = sourceHeight
    + (rows.length * fontSize * lineHeight + (showSource ? gap : 0)) / height;
  const { top, bottom } = captionAnchor(height, u, portrait, item, preset);
  const y = top !== undefined ? top / height : 1 - (bottom ?? 0) / height - plateHeight;
  return [0.5 - half, y, 0.5 + half, y + plateHeight];
}

/** Landscape lower-thirds lifted clear of the taller bilingual plates spoken over them, tested like the
 * layout gate: each plate mapped into the scene's coordinates by the shot every 0.25s of the overlap.
 * `plates` are the burnt-in caption items of a project with translations, each with its hardCaptionBox;
 * single-language projects pass none. A strip whose lifted spot would leave the frame on screen or cover
 * another strip up at the same time stays put for the gate to report. Mutates `o.y`.
 * @param {{id: string, type: string, start: number, duration?: number, captions?: unknown, shots?: any[], overlays?: any[]}[]} scenes
 * @param {{scene: string, start: number, end: number, box: [number, number, number, number]}[]} plates
 * @param {number} width @param {number} height @returns {{scene: string, i: number, y: number}[]} */
export function clearBilingualLowerThirds(scenes, plates, width, height) {
  if (!plates.length || height >= width * 1.5) return [];
  const moved = [];
  for (const sc of scenes) {
    if (sc.type === "device" || sc.captions === false || !sc.overlays?.length) continue;
    const spoken = plates.filter((c) => c.scene === sc.id);
    if (!spoken.length) continue;
    for (const [i, o] of sc.overlays.entries()) {
      if (o.type !== "lower-third" || o.on) continue;
      const box = lowerThirdBox(o, width, height);
      let hit = false, edge = Infinity;
      for (const c of spoken) {
        const a = Math.max(o.t, c.start - sc.start), b = Math.min(o.end, c.end - sc.start);
        for (let t = a; t < b; t += 0.25) {
          const band = captionBand(sc.shots, t, false, undefined, c.box);
          if (band[0] >= box[2] || box[0] >= band[2] || band[3] <= box[1]) continue;
          hit ||= band[1] < box[3];
          edge = Math.min(edge, band[1]);
        }
      }
      if (!hit) continue;
      const y = Math.floor((edge - (box[3] - box[1]) - 1e-6) * 100) / 100;
      const lifted = lowerThirdBox({ ...o, y }, width, height);
      if (lifted[1] < seenBox(sc.shots, o.t, Math.min(o.end, sc.duration ?? o.end))[1] + 0.02) continue;
      const covers = sc.overlays.some((p, k) => k !== i && p.type === "lower-third" && !p.on && p.t < o.end && o.t < p.end
        && meets(lifted, lowerThirdBox(p, width, height)));
      if (covers) continue;
      o.y = y;
      moved.push({ scene: sc.id, i, y });
    }
  }
  return moved;
}

/** @param {number} width @param {number} height @param {number} inset @param {number} labelHeight
 * @param {{text: string, y?: number, preset?: CaptionPreset, externalCue?: number, pages?: {text: string}[], translation?: {rows?: string[]}}[]} captions
 * @param {CaptionPreset} [preset] @param {"smart"} [wrap] @param {boolean} [showSource] */
export function portraitFocusLabelBottom(width, height, inset, labelHeight, captions, preset, wrap, showSource) {
  const gap = 14 * Math.min(width, height) / 1080;
  let labelEdge = height - portraitBottomInset(height, inset) - gap;
  const plates = captions.filter((c) => c.y !== undefined)
    .map((c) => hardCaptionBox(c, width, height, true, c.preset ?? preset ?? "default", c.translation?.rows || c.externalCue !== undefined ? wrap : undefined, showSource))
    .sort((a, b) => b[1] - a[1]);
  for (const [, top, , bottom] of plates) {
    if (top * height < labelEdge + gap && bottom * height > labelEdge - labelHeight) {
      labelEdge = top * height - gap;
    }
  }
  return height - labelEdge;
}

/** @param {number} count @param {number | undefined} columns @param {boolean} portrait */
export function statCardColumns(count, columns, portrait) {
  const natural = portrait ? (count > 3 ? 2 : 1) : count === 4 ? 2 : 3;
  return Math.max(1, Math.min(count, columns ?? natural, portrait ? natural : Infinity));
}
