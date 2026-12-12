// @ts-check
import { textEms } from "./labels.mjs";
import { easeOut } from "./ease.mjs";

/** @param {string | undefined} aspect @param {"contain" | "cover"} [fit]
 * @param {"contain" | "cover"} [portraitFit] */
export const mediaFitForAspect = (aspect, fit, portraitFit) =>
  aspect === "9:16" ? (portraitFit ?? fit ?? "contain") : fit;

export const FOCUS_MARK_DELAY = 0.7;
export const FOCUS_MARK_VISIBLE = 0.5;

/** @param {number} elapsed */
export const focusMarkProgress = (elapsed) => easeOut((elapsed - FOCUS_MARK_DELAY) / 0.5);

/** @param {number} height @param {number} inset */
export const portraitBottomInset = (height, inset) => Math.max(inset, height * 0.26);

/** @param {number} width @param {number} height @param {number} u
 * @param {string | undefined} title @param {string[]} yTicks @param {boolean} hasXLabel */
export function portraitChartLayout(width, height, u, title, yTicks, hasXLabel) {
  const titleLines = title ? Math.max(1, Math.ceil(textEms(title, 0.72) * 40 * u / width)) : 0;
  const titleHeight = titleLines ? (titleLines * 52 + 24) * u : 0;
  const left = Math.max(80 * u, Math.min(width * 0.24, (24 * Math.max(0, ...yTicks.map((s) => textEms(s, 0.72))) + 24) * u));
  const right = 24 * u, top = 124 * u, bottom = (hasXLabel ? 76 : 54) * u;
  const svgHeight = Math.max(top + bottom + 1, height - titleHeight);
  return { titleHeight, left, top, svgHeight, plotWidth: width - left - right, plotHeight: svgHeight - top - bottom };
}

/** @param {string} text @param {number} x @param {number} size
 * @param {number} left @param {number} right */
export function portraitChartText(text, x, size, left, right) {
  const ems = textEms(text, 0.72);
  const fontSize = ems ? Math.min(size, (right - left) / ems) : size;
  const half = ems * fontSize / 2;
  const center = Math.max(left + half, Math.min(right - half, x));
  return { x: center, fontSize, left: center - half, width: 2 * half };
}

/** @param {string} text @param {number} x @param {number} size
 * @param {number} left @param {number} right @param {boolean} annotated */
export const portraitChartTipLabel = (text, x, size, left, right, annotated) =>
  annotated ? null : portraitChartText(text, x, size, left, right);

/** @param {{left: number, width: number}} note @param {number} baseline
 * @param {number[][][]} lines @param {number} u @param {[number, number]} bounds */
export function portraitChartNoteY(note, baseline, lines, u, [minY, maxY]) {
  const left = note.left - 8 * u, right = note.left + note.width + 8 * u;
  for (const points of lines) {
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1], [x2, y2] = points[i];
      const from = Math.max(left, Math.min(x1, x2));
      const to = Math.min(right, Math.max(x1, x2));
      if (from > to) continue;
      const slope = x1 === x2 ? 0 : (y2 - y1) / (x2 - x1);
      const top = x1 === x2 ? Math.min(y1, y2) : y1 + (slope < 0 ? to - x1 : from - x1) * slope;
      baseline = Math.min(baseline, top - 64 * u);
    }
  }
  return Math.max(minY, Math.min(maxY, baseline));
}

/** @typedef {{left: number, width: number, fontSize: number, y: number}} ChartNote */
/** @param {{top: number, plotHeight: number}} layout @param {number} fontSize @param {number} u
 * @param {number} [yLabelY] @returns {[number, number]} */
export function portraitChartNoteBounds(layout, fontSize, u, yLabelY) {
  const top = yLabelY === undefined ? 4 * u - layout.top : yLabelY + 8 * u;
  return [top + fontSize, layout.plotHeight - 4 * u];
}

/** @param {ChartNote} note @param {ChartNote[]} placed @param {number} gap @param {[number, number]} bounds */
export function stackPortraitChartNote(note, placed, gap, [minY, maxY]) {
  const blocked = placed.filter((other) => note.left < other.left + other.width + gap && other.left < note.left + note.width + gap)
    .map((other) => [other.y - other.fontSize - gap, other.y + note.fontSize + gap])
    .sort(([a], [b]) => a - b);
  let above = note.y;
  for (const [lo, hi] of [...blocked].reverse()) if (lo < above && above < hi) above = lo;
  if (above >= minY && above <= maxY) return above;
  let below = note.y;
  for (const [lo, hi] of blocked) if (lo < below && below < hi) below = hi;
  return below >= minY && below <= maxY ? below : null;
}

/** @param {{text: string, x: number, y: number, size: number, note?: boolean}[]} labels
 * @param {{top: number, plotHeight: number}} layout @param {number} u
 * @param {number} left @param {number} right @param {number[][][]} lines @param {number | undefined} yLabelY */
export function placePortraitChartLabels(labels, layout, u, left, right, lines, yLabelY) {
  /** @type {ChartNote[]} */
  const occupied = [];
  /** @type {({x: number} & ChartNote)[]} */
  const placed = [];
  for (const label of labels) {
    const text = portraitChartText(label.text, label.x, label.size, left, right);
    if (text.fontSize < 24 * u) return null;
    const box = { ...text, fontSize: text.fontSize * 1.2 };
    const bounds = portraitChartNoteBounds(layout, box.fontSize, u, yLabelY);
    const y = label.note
      ? portraitChartNoteY(box, label.y - 80 * u, lines, u, bounds)
      : Math.max(bounds[0], Math.min(bounds[1], label.y - 34 * u));
    const baseline = stackPortraitChartNote({ ...box, y }, occupied, 12 * u, bounds);
    if (baseline === null) return null;
    occupied.push({ ...box, y: baseline });
    placed.push({ ...text, y: baseline });
  }
  return placed;
}

/** @param {{label: string, plotX: number}[]} labels @param {number} size
 * @param {number} left @param {number} right @param {number} gap */
export function portraitChartTicks(labels, size, left, right, gap) {
  const sorted = [...labels].sort((a, b) => a.plotX - b.plotX).map(({ label, plotX }) => ({
    label, plotX, ...portraitChartText(label, plotX, size, left, right),
  }));
  const first = sorted[0], last = sorted.at(-1);
  if (!first || first === last || !last) return sorted;
  /** @param {(typeof sorted)[number]} a @param {(typeof sorted)[number]} b */
  const fits = (a, b) => a.left + a.width + gap <= b.left;
  if (!fits(first, last)) {
    const midpoint = (left + right) / 2;
    const halfGap = Math.min(gap / 2, (right - left) / 4);
    return [
      { ...first, ...portraitChartText(first.label, first.plotX, size, left, midpoint - halfGap) },
      { ...last, ...portraitChartText(last.label, last.plotX, size, midpoint + halfGap, right) },
    ];
  }
  const kept = [first];
  for (const label of sorted.slice(1, -1)) {
    if (fits(kept[kept.length - 1], label) && fits(label, last)) kept.push(label);
  }
  return [...kept, last];
}

/** @typedef {{x: number, y: number, w: number, h: number}} FocusRect */
/** @template {FocusRect} T @param {T} region @param {number} sourceAspect @param {number} regionAspect */
export function focusRegionInMedia(region, sourceAspect, regionAspect) {
  const w = Math.min(1, regionAspect / sourceAspect), h = Math.min(1, sourceAspect / regionAspect);
  return { ...region, ...projectFocusRegion({ x: (1 - w) / 2, y: (1 - h) / 2, w, h }, region) };
}

/** @param {number} width @param {number} height @param {number} aspect */
function focusBase(width, height, aspect) {
  const w = Math.min(width, height * aspect);
  return { w, h: w / aspect };
}

/** @param {number} width @param {number} height @param {number} aspect @param {FocusRect} region @param {number} zoom */
export function portraitFocusZoom(width, height, aspect, region, zoom) {
  const { w, h } = focusBase(width, height, aspect);
  return Math.max(1, Math.min(zoom, 0.94 * width / (region.w * w), 0.94 * height / (region.h * h)));
}

/** @param {number} width @param {number} height @param {number} aspect @param {number} cx @param {number} cy @param {number} zoom @param {FocusRect} [region]
 * @returns {FocusRect} */
export function portraitFocusImage(width, height, aspect, cx, cy, zoom, region) {
  const base = focusBase(width, height, aspect);
  const w = base.w * zoom, h = base.h * zoom;
  /** @param {number} span @param {number} image @param {number} center */
  const offset = (span, image, center) => image <= span
    ? (span - image) / 2
    : Math.min(0, Math.max(span - image, span / 2 - center * image));
  /** @param {number} span @param {number} image @param {number} center @param {number} [start] @param {number} [size] */
  const keep = (span, image, center, start, size) => {
    const x = offset(span, image, center);
    if (start === undefined || size === undefined || image <= span) return x;
    const lo = Math.max(span - image, -start * image);
    const hi = Math.min(0, span - (start + size) * image);
    return lo <= hi ? Math.max(lo, Math.min(hi, x)) : x;
  };
  return { x: keep(width, w, cx, region?.x, region?.w), y: keep(height, h, cy, region?.y, region?.h), w, h };
}

/** @param {FocusRect} image @param {FocusRect} region @returns {FocusRect} */
export const projectFocusRegion = (image, region) => ({
  x: image.x + region.x * image.w, y: image.y + region.y * image.h,
  w: region.w * image.w, h: region.h * image.h,
});
