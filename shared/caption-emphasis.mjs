// @ts-check

/** @typedef {{ start: number, end: number }} CaptionEmphasisSpan */

/** @param {string} text @param {string[]} [phrases] @returns {CaptionEmphasisSpan[]} */
export function captionEmphasisSpans(text, phrases) {
  const matches = [];
  for (const phrase of new Set(phrases)) {
    if (!phrase.trim()) continue;
    for (let start = text.indexOf(phrase); start !== -1; start = text.indexOf(phrase, start + 1)) {
      matches.push({ start, end: start + phrase.length });
    }
  }
  const spans = [];
  for (const match of matches.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (match.start >= (spans.at(-1)?.end ?? 0)) spans.push(match);
  }
  return spans;
}

/** @param {string} text @param {CaptionEmphasisSpan[]} spans @param {number} [start] */
export function captionEmphasisRuns(text, spans, start = 0) {
  const runs = [];
  let at = 0;
  for (const span of spans) {
    const from = Math.max(at, span.start - start), to = Math.min(text.length, span.end - start);
    if (from >= to) continue;
    if (from > at) runs.push({ text: text.slice(at, from), emphasized: false });
    runs.push({ text: text.slice(from, to), emphasized: true });
    at = to;
  }
  if (at < text.length) runs.push({ text: text.slice(at), emphasized: false });
  return runs;
}

/** @param {CaptionEmphasisSpan[] | undefined} spans @param {number} offset */
export const captionEmphasizedAt = (spans, offset) => spans?.some(({ start, end }) => start <= offset && offset < end) ?? false;

const KEY = /([$¥€£]?\d[\d,.]*\s*(?:%|万亿|亿|万|倍|美元|元|[kKmMbB]\b)?|[A-Za-z][A-Za-z0-9.&-]*)/;

/** @param {string} text */
export function kineticCaptionTokens(text) {
  let at = 0, start = 0;
  return text.split(KEY).map((part, i) => {
    const chars = Array.from(part);
    const token = { chars, at, start, key: i % 2 === 1 };
    at += chars.length;
    start += part.length;
    return token;
  }).filter((token) => token.chars.length);
}
