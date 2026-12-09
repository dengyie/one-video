// @ts-check
import { clamp01 } from "./ease.mjs";

const LEAD = 0.05;
const LINGER = 0.25;
const FADE = 0.12;
const MIN_READING = 0.6;
const MAX_LINGER = 0.45;

/** @typedef {{text: string, startMs: number, endMs: number}} CaptionWord */
/** @typedef {CaptionWord & {words: CaptionWord[]}} CaptionPage */
/** @typedef {[startMs: number, endMs: number]} CaptionSilence */

/** @param {CaptionPage[] | undefined} pages @param {number} t @param {CaptionSilence[]} [silences] */
export function captionPageAt(pages, t, silences) {
  if (!pages?.length) return undefined;
  const ms = t * 1000 + 1e-6;
  let page = pages[0];
  for (let i = 1; i < pages.length && pages[i].startMs <= ms; i++) page = pages[i];
  const active = silences?.some(([start, end]) => start <= ms && ms < end)
    ? -1 : page.words.findIndex((word) => word.startMs <= ms && ms < word.endMs);
  return { page, active };
}

/** @param {{text: string, start: number, end: number, pages?: CaptionPage[], words?: CaptionWord[], cardSilences?: CaptionSilence[]}} item
 * @param {number} t @param {boolean} highlightFullLine */
export function captionPresentationAt(item, t, highlightFullLine) {
  const pages = item.pages?.length ? item.pages : highlightFullLine && item.words?.length
    ? [{ text: item.text, startMs: item.start * 1000, endMs: item.end * 1000, words: item.words }] : undefined;
  const card = captionPageAt(pages, t, item.cardSilences);
  let offset = 0;
  if (card) for (const page of pages ?? []) {
    if (page === card.page) break;
    offset += page.text.length;
  }
  return { text: card?.page.text ?? item.text, offset, card };
}

/** @typedef {{start: number, end: number, scene?: string, text?: string, externalCue?: number}} CaptionLine */
/** @typedef {{enabled: boolean, style: string, bilingual?: {sourceBurnIn: boolean, translationBurnIn: boolean}}} CaptionSwitches */

/** @param {CaptionSwitches | undefined} captions */
export const sourceCaptionVisible = (captions) => Boolean(captions?.enabled && captions.style !== "none" && captions.bilingual?.sourceBurnIn !== false);

/** @param {CaptionSwitches | undefined} captions @param {{translation?: {rows?: string[]}}} item */
export const translationCaptionVisible = (captions, item) =>
  Boolean(captions?.enabled && captions.style !== "none" && captions.bilingual?.translationBurnIn && item.translation?.rows?.length);

/** @param {CaptionSwitches | undefined} captions @param {{translation?: {rows?: string[]}}} item */
export const hardCaptionVisible = (captions, item) => sourceCaptionVisible(captions) || translationCaptionVisible(captions, item);

/** @template {CaptionLine} T @param {T[]} items @param {ReadonlyMap<string, {start: number, end: number}>} [sceneBounds] */
export function captionWindows(items, sceneBounds) {
  const sorted = [...items].sort((a, b) => a.start - b.start);
  const natural = sorted.map((item) => {
    const bounds = item.scene === undefined ? undefined : sceneBounds?.get(item.scene);
    const start = Math.max(bounds?.start ?? 0, item.start - LEAD);
    const readingUnits = [...(item.text ?? "")].reduce((n, ch) => n
      + (/\p{Script=Han}/u.test(ch) ? 1 : /[\p{L}\p{N}]/u.test(ch) ? 0.5 : 0), 0);
    const linger = item.text
      ? Math.min(MAX_LINGER, Math.max(LINGER, start + Math.max(MIN_READING, readingUnits / 12) - item.end))
      : LINGER;
    return { start, end: Math.min(bounds?.end ?? Infinity, item.end + linger) };
  });
  const joins = (/** @type {number} */ first, /** @type {number} */ next) => sorted[first].scene === sorted[next].scene
    && sorted[first].externalCue === undefined && sorted[next].externalCue === undefined
    && natural[next].start <= natural[first].end + 1e-6;
  return sorted.map((item, i) => {
    if (item.externalCue !== undefined) {
      const bounds = item.scene === undefined ? undefined : sceneBounds?.get(item.scene);
      const atSceneEdge = (/** @type {number} */ time, /** @type {number | undefined} */ edge) => (
        edge !== undefined && time === Math.round(edge * 1000) / 1000 ? edge : time
      );
      return { item, start: atSceneEdge(item.start, bounds?.start), end: atSceneEdge(item.end, bounds?.end), joinedIn: true, joinedOut: true };
    }
    const joinedIn = i > 0 && joins(i - 1, i);
    const joinedOut = i + 1 < sorted.length && joins(i, i + 1);
    return {
      item,
      start: joinedIn ? item.start : natural[i].start,
      end: joinedOut ? sorted[i + 1].start : natural[i].end,
      joinedIn,
      joinedOut,
    };
  });
}

/** @template {CaptionLine} T @param {ReturnType<typeof captionWindows<T>>} windows @param {number} t */
export function captionAt(windows, t) {
  let lo = 0, hi = windows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (t >= windows[mid].start) lo = mid + 1;
    else hi = mid;
  }
  const window = windows[lo - 1];
  if (!window || t >= window.end) return undefined;
  const fadeIn = window.joinedIn ? 1 : clamp01((t - window.start) / FADE);
  const fadeOut = window.joinedOut ? 1 : clamp01((window.end - t) / FADE);
  return { item: window.item, fadeIn, opacity: Math.min(fadeIn, fadeOut) };
}

/** @param {{text: string, start: number, end: number, words?: {text: string, startMs: number, endMs: number}[]}} item
 * @param {number} t @param {CaptionPage} [page] */
export function captionSpokenCount(item, t, page) {
  const words = page?.words ?? item.words;
  if (words?.length) {
    let spoken = 0;
    for (const word of words) {
      if (t * 1000 + 1e-6 < word.startMs) break;
      spoken += [...word.text].length;
    }
    return spoken;
  }
  const progress = clamp01((t - item.start) / Math.max(0.1, item.end - item.start));
  return Math.floor(progress * [...item.text].length + 0.5);
}
