import { normalizeForMatch, spokenLength } from "../core/text.mjs";
import { placeCaptions } from "./layout.mjs";
import { buildCaptionPages, captionCardWords, CARD_PAUSE_MS } from "./pages.mjs";

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const PAUSE_MARK = /[，,、；;：:。！？!?…]["'”’」』）】\s]*$/u;

function betterMatch(a, b) {
  if (!b || a.marked !== b.marked) return !b || a.marked > b.marked;
  if (a.markedError !== b.markedError) return a.markedError < b.markedError;
  return a.count > b.count || (a.count === b.count && a.error < b.error);
}

function matchPauses(runs, start, end, pauses, cardCuts) {
  const linePauses = pauses.filter(([lo, hi]) => lo > start && hi < end);
  const total = runs.reduce((sum, run) => sum + run.weight, 0);
  const candidates = [];
  let previousMatches = 0;
  let best;
  let weight = 0;
  for (let cut = 1; cut < runs.length; cut++) {
    weight += runs[cut - 1].weight;
    const marked = Number(PAUSE_MARK.test(runs[cut - 1].text));
    if (cardCuts ? !cardCuts.has(cut) : !marked) continue;
    const estimate = start + (end - start) * weight / total;
    for (const [lo, hi] of linePauses) {
      if (lo - start < cut || end - hi < runs.length - cut) continue;
      const distance = Math.max(lo - estimate, estimate - hi, 0);
      if (marked ? distance >= 450 : hi - lo < CARD_PAUSE_MS || distance > CARD_PAUSE_MS) continue;
      const error = Math.abs((lo + hi) / 2 - estimate);
      const markedError = marked * error;
      let match = { cut, lo, hi, count: 1, error, marked, markedError, previous: null };
      for (let i = 0; i < previousMatches; i++) {
        const prior = candidates[i];
        if (lo - prior.hi < cut - prior.cut) continue;
        const combined = { cut, lo, hi, count: prior.count + 1, error: prior.error + error,
          marked: prior.marked + marked, markedError: prior.markedError + markedError, previous: prior };
        if (betterMatch(combined, match)) match = combined;
      }
      candidates.push(match);
      if (betterMatch(match, best)) best = match;
    }
    previousMatches = candidates.length;
  }
  const matches = [];
  for (let match = best; match; match = match.previous) matches.push(match);
  return matches.reverse();
}

function estimateWords(text, startMs, endMs, pauses, pageConfig) {
  const runs = [];
  let prefix = "";
  for (const { segment, isWordLike } of wordSegmenter.segment(text)) {
    if (isWordLike) {
      runs.push({ text: prefix + segment, weight: Math.max(1, spokenLength(segment)) });
      prefix = "";
    } else if (runs.length) runs.at(-1).text += segment;
    else prefix += segment;
  }
  if (!runs.length || endMs - startMs < runs.length) return undefined;
  let start = pauses.find(([lo, hi]) => lo <= startMs && hi > startMs && hi - startMs <= 150
    && endMs - hi >= runs.length)?.[1] ?? startMs;
  const words = [];
  function addGroup(first, last, end) {
    const count = last - first;
    const total = runs.slice(first, last).reduce((sum, run) => sum + run.weight, 0);
    let elapsed = 0;
    let boundary = start;
    for (let i = first; i < last; i++) {
      const { text, weight } = runs[i];
      const startMs = boundary;
      elapsed += weight;
      boundary = start + i - first + 1 + Math.round(elapsed / total * (end - start - count));
      words.push({ text, startMs, endMs: boundary });
    }
  }

  let first = 0;
  const cardCuts = pageConfig && captionCardWords(text, runs, pageConfig).cuts;
  for (const { cut, lo, hi } of matchPauses(runs, start, endMs, pauses, cardCuts)) {
    addGroup(first, cut, lo);
    first = cut;
    start = hi;
  }
  addGroup(first, runs.length, endMs);
  return words;
}

export function sceneCaptions(scene, lines) {
  if (scene.captions !== undefined && scene.captions !== null) return scene.captions;
  const readAloud = scene.type === "quote" && typeof scene.props?.text === "string" && lines.length > 0
    && normalizeForMatch(scene.props.text) === normalizeForMatch(lines.map((l) => l.text).join(""));
  return !readAloud;
}

export function compileCaptions(scenes, config, { place = placeCaptions, speechPauses, ...layout }) {
  const pageConfig = config?.style === "word-cards" ? { width: layout.width, height: layout.height, captions: config } : undefined;
  const items = scenes.flatMap((scene) => {
    const offset = scene.from / layout.fps;
    const toMs = (t) => Math.round((offset + t) * 1000);
    const pauses = (scene.lines.length ? speechPauses?.(scene) ?? [] : []).map(([lo, hi]) => [toMs(lo), toMs(hi)]);
    return scene.lines.map((line) => {
      const startMs = toMs(line.start), endMs = toMs(line.end);
      const words = estimateWords(line.text, startMs, endMs, pauses);
      const cardWords = pageConfig && pauses.some(([lo, hi]) => lo > startMs && hi < endMs && hi - lo >= CARD_PAUSE_MS)
        ? estimateWords(line.text, startMs, endMs, pauses, pageConfig) : words;
      const pages = pageConfig && buildCaptionPages(line.text, cardWords, pageConfig);
      const cardSilences = pages ? pauses.flatMap(([lo, hi]) => {
        const start = Math.max(startMs, lo), end = Math.min(endMs, hi);
        return start < end ? [[start, end]] : [];
      }) : [];
      return {
        scene: scene.id, text: line.text, start: startMs / 1000, end: endMs / 1000,
        ...(words && { words }),
        ...(pages && { pages }),
        ...(cardSilences.length && { cardSilences }),
      };
    });
  });
  place(scenes, items, layout);
  return { enabled: config?.enabled !== false, style: config?.style ?? "line", items };
}
