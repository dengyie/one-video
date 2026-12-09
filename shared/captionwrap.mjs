// @ts-check
import { textEms } from "./labels.mjs";

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });
const words = new Intl.Segmenter("zh", { granularity: "word" });
const token = /\d{4}-\d{2}-\d{2}|(?:\d{1,4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,4}\s*年\s*\d{1,2}\s*月|\d*\p{Script=Latin}[\p{Script=Latin}\p{M}\d]*(?:[&.'’\-][\p{Script=Latin}\p{M}\d]+)*|(?:\p{Sc}\s*)?\d+(?:[.,]\d+)*(?:[%％]|(?:万亿|亿|万)?(?:美元|元)|万亿|亿|万|天|年|月|日)?/gu;
const closing = /^[\p{Pe}\p{Pf}，。、；：！？,.!?;:%％…]/u;
const opening = /[\p{Ps}\p{Pi}]$/u;
const clause = /[，。、；：！？,.!?;:…][\p{Pe}\p{Pf}]*$/u;
const trailingParticle = /^[的地得了着过吗呢吧啊]/u;

/** @param {string} text @param {number} fontSize @param {number} letterSpacing */
export const captionRowWidth = (text, fontSize, letterSpacing) => textEms(text, 0.66) * fontSize + [...text].length * letterSpacing;

/**
 * @param {string} text @param {number} room @param {number} fontSize @param {number} letterSpacing @param {boolean} [preserveBreaks]
 * @param {(word: string) => boolean} [protectWord]
 * @returns {{ text: string, start: number }[]}
 */
export function wrapCaption(text, room, fontSize, letterSpacing, preserveBreaks = false, protectWord) {
  if (preserveBreaks && text.includes("\n")) {
    let offset = 0;
    return text.split("\n").flatMap((line) => {
      const rows = wrapCaption(line, room, fontSize, letterSpacing, false, protectWord).map(({ text, start }) => ({ text, start: offset + start }));
      offset += line.length + 1;
      return rows;
    });
  }
  const whole = [{ text, start: 0 }];
  const widthOf = (/** @type {string} */ s) => captionRowWidth(s, fontSize, letterSpacing);
  if (room <= 0 || widthOf(text.trim()) <= room) return whole;

  const protectedCuts = new Set();
  for (const { 0: part, index } of text.matchAll(token)) {
    for (let i = index + 1; i < index + part.length; i++) protectedCuts.add(i);
  }
  const wordCuts = new Set();
  for (const { index, segment, isWordLike } of words.segment(text)) {
    wordCuts.add(index);
    if (isWordLike && protectWord?.(segment)) {
      for (let i = index + 1; i < index + segment.length; i++) protectedCuts.add(i);
    }
  }
  const cuts = [0];
  for (const { index } of graphemes.segment(text)) {
    if (index === 0 || protectedCuts.has(index) || /\s/u.test(text[index - 1])) continue;
    const before = text.slice(0, index), after = text.slice(index).trimStart();
    if (after && !closing.test(after) && !opening.test(before)) cuts.push(index);
  }
  cuts.push(text.length);

  const last = cuts.length - 1;
  const best = Array(last + 1).fill(Infinity);
  const rowCount = Array(last + 1).fill(Infinity);
  const next = Array(last);
  best[last] = 0;
  rowCount[last] = 0;
  for (let i = last - 1; i >= 0; i--) {
    for (let j = i + 1; j <= last; j++) {
      const part = text.slice(cuts[i], cuts[j]).trim();
      const width = widthOf(part);
      if (width > room && j > i + 1) break;
      const after = text.slice(cuts[j]).trimStart();
      const wordStart = text.length - after.length;
      const boundary = j === last || clause.test(part) ? 0
        : trailingParticle.test(after) ? 0.85
        : wordCuts.has(wordStart) ? 0.14 : 0.6;
      const tiny = [...graphemes.segment(part)].length < 2 ? 1 : 0;
      const score = best[j] + (1 - width / room) ** 2 + boundary + tiny;
      const count = 1 + rowCount[j];
      if (count < rowCount[i] || (count === rowCount[i] && score < best[i])) {
        best[i] = score;
        rowCount[i] = count;
        next[i] = j;
      }
    }
  }
  if (rowCount[0] === 1) return whole;
  const rows = [];
  for (let i = 0; i < last; i = next[i]) {
    const raw = text.slice(cuts[i], cuts[next[i]]);
    const start = cuts[i] + raw.length - raw.trimStart().length;
    rows.push({ text: raw.trim(), start });
  }
  return rows;
}
