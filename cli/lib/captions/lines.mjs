// Caption lines: how narration is cut into on-screen lines. Each line is also one TTS unit (or one
// pause-aligned slice of the scene audio), so the cut decides caption timing too.
import { visualLength } from "../core/text.mjs";

const SENTENCE_END = /[。！？!?；;…]/;
const CLAUSE_END = /[，,、：:]/;
const TRAILING = /[。！？!?；;…，,、：:\s]+$/u;
const QUANTITY_PREFIX = /(?:约|近|超(?:过)?|逾|不到|不足|至少|至多)\s*(?=\d)/u;
const LATIN = String.raw`(?:\p{Script=Latin}|\d+\p{Script=Latin})[\p{Script=Latin}\p{M}\d]*`;
const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
const TOKEN = new RegExp(
  String.raw`${LATIN}(?:[.'’-][\p{Script=Latin}\p{M}\d]+)*|(${QUANTITY_PREFIX.source})?${NUMBER}(?:%|(?:万亿|亿|万)?(?:美元|元)|万亿|亿|万)?`, "gu",
);
const CURRENCY_SIGN = /[$¥￥€£]/u;
const CARD_DAY = String.raw`\d{1,2}\s*(?:日(?!元)|号)`;
const CARD_DATE = String.raw`\d{1,4}\s*年\s*\d{1,2}\s*月(?:\s*${CARD_DAY})?|\d{1,2}\s*月\s*${CARD_DAY}`;
const CARD_TOKEN = new RegExp(
  String.raw`${LATIN}(?:[&.'’-][\p{Script=Latin}\p{M}\d]+)*|(?<!\d)(?:${CARD_DATE})|(${QUANTITY_PREFIX.source})?(\p{Sc}\s*)?${NUMBER}(?:${CURRENCY_SIGN.source}(?!\d)|[%％]|(?:万亿|亿|万)?(?:美元|港元|欧元|英镑|日元|元|吨|千克|公斤|克|千米|公里|米|升|倍)|万亿|亿|万|\s*(?:年|个月|月|天|日(?!元)|小时|分钟|秒))?`, "gu",
);
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });
const HAN_SUFFIX = /^[的地得了着过吗呢吧啊]/u;
const HAN_PHRASE_START = new Set(["但是", "不过", "而且", "因此", "所以", "于是", "以及", "而", "直接", "逐步", "同时", "随后"]);
const CLOSE = /^[，。、；：！？,.!?;:%％）)】\]》”’]/u;
const OPEN = /[（(【\[《“‘]$/u;

// Portrait as the engine decides it (height ≥ 1.5 × width), so a custom width/height counts too.
export function captionMaxChars(config) {
  const portrait = config.width && config.height ? config.height >= config.width * 1.5 : config.aspect === "9:16";
  return config.captions?.maxChars ?? (portrait ? 13 : 22);
}

// Resolve a scene's narration into caption/TTS lines.
export function sceneLines(scene, config) {
  if (Array.isArray(scene.lines)) return scene.lines.map((l) => (typeof l === "string" ? { text: l, pause: "sentence" } : { pause: "sentence", ...l }));
  if (!scene.narration) return [];
  return splitLines(scene.narration, captionMaxChars(config));
}

// Split narration into caption lines; each line is also one TTS request,
// so its measured audio duration gives exact caption timing.
export function splitLines(text, maxChars = 24) {
  const lines = [];
  for (const sentence of chunk(text, SENTENCE_END)) {
    const pause = "sentence";
    if (visualLength(sentence) <= maxChars) { push(lines, sentence, pause); continue; }
    let cur = "";
    const clauses = chunk(sentence, CLAUSE_END);
    clauses.forEach((c, i) => {
      if (cur && visualLength(cur + c) > maxChars) { flushLong(lines, cur, maxChars, "clause"); cur = c; }
      else cur += c;
      if (i === clauses.length - 1) flushLong(lines, cur, maxChars, pause);
    });
  }
  return lines;
}

function chunk(text, re) {
  const out = [];
  let cur = "";
  const chars = [...text.replace(/\s*\n\s*/g, "")];
  for (const [i, ch] of chars.entries()) {
    cur += ch;
    const numericComma = ch === "," && /\d/.test(chars[i - 1] ?? "") && /\d/.test(chars[i + 1] ?? "");
    if (!numericComma && re.test(ch)) { out.push(cur); cur = ""; }
  }
  if (cur.trim()) out.push(cur);
  return out.filter((s) => s.trim());
}

function push(lines, raw, pause) {
  const text = raw.replace(TRAILING, "").trim();
  if (text) lines.push({ text, pause });
}

export function captionTokenCuts(text, maxChars, keepWideTokens = false) {
  const protectedCuts = new Set();
  const quantities = new Set();
  const prefixes = new Map();
  for (const m of text.matchAll(keepWideTokens ? CARD_TOKEN : TOKEN)) {
    const qualified = visualLength(m[0]) <= maxChars + 1e-9;
    const bare = qualified ? 0 : m[1]?.length ?? 0;
    if (!keepWideTokens && visualLength(m[0].slice(bare)) > maxChars + 1e-9) continue;
    for (let k = m.index + bare + 1; k < m.index + m[0].length; k++) protectedCuts.add(k);
    if (m[1] && qualified) quantities.add(m.index);
    if (m[2]) prefixes.set(m.index + (m[1]?.length ?? 0) + m[2].length, m[2].length);
  }
  for (const { index } of text.matchAll(/(?<=\d),(?=\d)/g)) {
    protectedCuts.add(index);
    protectedCuts.add(index + 1);
  }
  return { protectedCuts, quantities, prefixes };
}

function flushLong(lines, s, maxChars, pause) {
  const text = s.replace(TRAILING, "").trim();
  if (visualLength(text) <= maxChars) { push(lines, text, pause); return; }

  const words = new Map(Array.from(segmenter.segment(text), ({ index, segment }) => [index, segment]));
  const { protectedCuts, quantities } = captionTokenCuts(text, maxChars);
  const edges = Array.from(graphemes.segment(text), ({ index }) => index).filter((i) => !protectedCuts.has(i));
  edges.push(text.length);

  const cost = Array(edges.length).fill(Infinity);
  const next = Array(edges.length);
  const last = edges.length - 1;
  cost[last] = 0;
  for (let i = last - 1; i >= 0; i--) {
    for (let j = i + 1; j <= last; j++) {
      const raw = text.slice(edges[i], edges[j]).trim();
      const width = visualLength(raw.replace(TRAILING, ""));
      if (width > maxChars + 1e-9 && j > i + 1) break;
      const following = text.slice(edges[j]).trimStart();
      const word = words.get(edges[j]);
      let semantic = 0;
      if (j < last && !CLAUSE_END.test(raw.at(-1))) {
        if (CLOSE.test(following) || OPEN.test(raw)) semantic = 24;
        else if (word?.length === 1 && HAN_SUFFIX.test(word)) semantic = 12;
        else if (!quantities.has(edges[j]) && !HAN_PHRASE_START.has(word)) semantic = word || /\s/u.test(text[edges[j] - 1]) ? 1 : 16;
      }
      const short = width < Math.min(4, maxChars / 3) ? 18 : 0;
      const candidate = cost[j] + 8 + 8 * (1 - width / maxChars) ** 2 + short + semantic;
      if (candidate <= cost[i]) { cost[i] = candidate; next[i] = j; }
    }
  }
  for (let i = 0; i < last; i = next[i]) {
    const j = next[i];
    push(lines, text.slice(edges[i], edges[j]), j === last ? pause : "clause");
  }
}
