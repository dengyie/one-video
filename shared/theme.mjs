// @ts-check
import { contrastRatio, highlightInk, relativeLuminance } from "./contrast.mjs";

export const BRIGHT_STYLE_NAMES = /** @type {const} */ (["playful-collage", "bright-play", "bright-paper", "bright-coral"]);

const surfaces = /** @type {const} */ ({
  card: ["surface", "onSurface", "transparent"],
  mediaCard: ["surfaceElevated", "onSurfaceElevated", "rgba(6,10,24,0.58)"],
  header: ["header", "onHeader", "transparent"],
  lowerThird: ["overlay", "onOverlay", "rgba(6,10,24,0.78)"],
  stamp: ["overlay", "onOverlay", "rgba(0,0,0,0.25)"],
  mediaNote: ["overlay", "onOverlay", "rgba(0,0,0,0.45)"],
  credit: ["labelSurface", "onLabel", "transparent"],
  tag: ["labelSurface", "onLabel", "rgba(6,10,24,0.8)"],
});

/** @typedef {(typeof surfaces)[keyof typeof surfaces][0 | 1]} SurfaceToken */
/** @typedef {Partial<Record<SurfaceToken, string>>} SurfaceColors */

/**
 * @param {SurfaceColors & {text: string, muted: string}} colors
 * @param {keyof typeof surfaces} role
 */
export function resolveSurface(colors, role) {
  const [surface, foreground, fallback] = surfaces[role];
  const ink = colors[foreground];
  return { background: colors[surface] ?? fallback, ink, color: ink ?? colors.text, muted: ink ?? colors.muted };
}

/** @param {{body: string, label?: string}} fonts */
export function resolveLabelFont(fonts) {
  return fonts.label ?? fonts.body;
}

/** @param {string | undefined} kind */
export const canvasItemUsesSurface = (kind) => kind === "stat" || kind === "bar";

/**
 * @param {SurfaceColors & {text: string, muted: string, accent: string}} colors
 * @param {string | undefined} kind
 * @param {string} [authored]
 */
export function resolveCanvasItemInk(colors, kind, authored) {
  const paper = canvasItemUsesSurface(kind) ? resolveSurface(colors, "card") : undefined;
  return { label: paper?.muted ?? colors.muted, value: authored ?? paper?.ink ?? colors.accent };
}

/**
 * @param {{border: string, onSurface?: string}} colors
 * @param {string} preferredFill
 */
export function resolveCanvasBarColors(colors, preferredFill) {
  const track = colors.border;
  if (colors.onSurface === undefined || (contrastRatio(preferredFill, track) ?? 0) >= 3) {
    return { fill: preferredFill, track };
  }
  if (relativeLuminance(track) !== null) return { fill: highlightInk(track), track };
  if (relativeLuminance(preferredFill) !== null) return { fill: preferredFill, track: highlightInk(preferredFill) };
  return { fill: "#000", track: "#fff" };
}
