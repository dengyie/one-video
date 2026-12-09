import { normalizeForMatch, spokenLength } from "../core/text.mjs";
import { placeCaptions } from "./layout.mjs";
import { buildCaptionPages, captionCardWords, CARD_PAUSE_MS } from "./pages.mjs";
import { importCaptions } from "./import.mjs";
import { captionEmphasisSpans } from "../../../shared/caption-emphasis.mjs";
import { bilingualConfig, bindTranslations, translationFor } from "./bilingual.mjs";

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const PAUSE_MARK = /[，,、；;：:。！？!?…]["'”’」』）】\s]*$/u;

function betterMatch(a, b) {
  if (!b || a.longCount !== b.longCount) return !b || a.longCount > b.longCount;
  if (a.count !== b.count) return a.count > b.count;
  if (a.marked !== b.marked) return a.marked > b.marked;
  return a.error < b.error;
}

function speechClock(start, end, pauses) {
  const spans = [];
  let from = start, length = 0;
  function add(to) {
    if (to <= from) return;
    spans.push({ from, to, offset: length });
    length += to - from;
  }
  for (const [lo, hi] of pauses) {
    if (hi <= from) continue;
    if (lo >= end) break;
    add(lo);
    from = Math.min(end, hi);
  }
  add(end);
  return {
    length,
    before: (time) => spans.reduce((total, { from, to }) => total + Math.max(0, Math.min(time, to) - from), 0),
    wallAt(offset, isEnd) {
      const span = spans.find(({ from, to, offset: first }) => (
        isEnd ? offset <= first + to - from : offset < first + to - from
      ));
      return span.from + offset - span.offset;
    },
  };
}

function clipPauses(pauses, start, end) {
  const clipped = [];
  for (const [lo, hi] of [...pauses].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, lo), to = Math.min(end, hi);
    if (from >= to) continue;
    const last = clipped.at(-1);
    if (last && last[1] >= from) last[1] = Math.max(last[1], to);
    else clipped.push([from, to]);
  }
  return clipped;
}

function matchPauses(runs, start, end, pauses, cardCuts, clock) {
  const linePauses = pauses.filter(([lo, hi]) => lo > start && hi < end);
  const at = clock ? clock.before : (time) => time - start;
  const length = clock ? clock.length : end - start;
  const anchors = linePauses.map(([lo, hi]) => ({ lo, hi, before: at(lo), after: at(hi) }));
  const total = runs.reduce((sum, run) => sum + run.weight, 0);
  const candidates = [];
  let previousMatches = 0;
  let best;
  let weight = 0;
  for (let cut = 1; cut < runs.length; cut++) {
    weight += runs[cut - 1].weight;
    const marked = Number(PAUSE_MARK.test(runs[cut - 1].text));
    if (cardCuts ? !cardCuts.has(cut) : !marked) continue;
    const estimate = length * weight / total;
    for (const { lo, hi, before, after } of anchors) {
      if (before < cut || length - after < runs.length - cut) continue;
      const distance = Math.max(before - estimate, estimate - after, 0);
      const longCount = Number(Boolean(cardCuts) && hi - lo >= CARD_PAUSE_MS);
      const plausibleMark = Number(Boolean(marked) && distance < 450);
      if (!longCount && !plausibleMark) continue;
      const error = Math.abs((before + after) / 2 - estimate);
      let match = { cut, before, after, count: 1, error, longCount, marked: plausibleMark, previous: null };
      for (let i = 0; i < previousMatches; i++) {
        const prior = candidates[i];
        if (before - prior.after < cut - prior.cut) continue;
        const combined = { cut, before, after, count: prior.count + 1, error: prior.error + error,
          longCount: prior.longCount + longCount, marked: prior.marked + plausibleMark, previous: prior };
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
  const start = pageConfig ? startMs : pauses.find(([lo, hi]) => lo <= startMs && hi > startMs && hi - startMs <= 150
    && endMs - hi >= runs.length)?.[1] ?? startMs;
  const clock = speechClock(start, endMs, pageConfig ? pauses : []);
  if (clock.length < runs.length) return undefined;
  const words = [];
  function addGroup(first, last, from, to) {
    const count = last - first;
    const total = runs.slice(first, last).reduce((sum, run) => sum + run.weight, 0);
    let elapsed = 0;
    let boundary = from;
    for (let i = first; i < last; i++) {
      const { text, weight } = runs[i];
      const startMs = clock.wallAt(boundary, false);
      elapsed += weight;
      boundary = from + i - first + 1 + Math.round(elapsed / total * (to - from - count));
      words.push({ text, startMs, endMs: clock.wallAt(boundary, true) });
    }
  }

  let first = 0;
  let from = 0;
  const cardCuts = pageConfig && captionCardWords(text, runs, pageConfig).cuts;
  for (const { cut, before, after } of matchPauses(runs, start, endMs, pauses, cardCuts, pageConfig && clock)) {
    addGroup(first, cut, from, before);
    first = cut;
    from = after;
  }
  addGroup(first, runs.length, from, clock.length);
  return words;
}

export function sceneCaptions(scene, lines) {
  if (scene.captions !== undefined && scene.captions !== null) return scene.captions;
  const readAloud = scene.type === "quote" && typeof scene.props?.text === "string" && lines.length > 0
    && normalizeForMatch(scene.props.text) === normalizeForMatch(lines.map((l) => l.text).join(""));
  return !readAloud;
}

function compileSpokenWords(rawWords, text, startMs, endMs, toMs) {
  if (!Array.isArray(rawWords) || !rawWords.length) return null;
  if (rawWords.map((w) => w?.text ?? "").join("") !== text) return null;
  if (rawWords.some((w) => !Number.isFinite(w?.start) || !Number.isFinite(w?.end) || w.end < w.start)) return null;
  let cursor = startMs;
  return rawWords.map((w, i) => {
    const ws = Math.max(cursor, Math.min(endMs, toMs(w.start)));
    const we = i === rawWords.length - 1 ? Math.max(ws, endMs) : Math.max(ws, Math.min(endMs, toMs(w.end)));
    cursor = we;
    return { text: w.text, startMs: ws, endMs: we };
  });
}

function compileAlignedWords(rawWords, text, startMs, endMs, toMs) {
  if (!rawWords?.length || rawWords.map((word) => word.text).join("") !== text) return null;
  let cursor = startMs;
  const words = [];
  for (const { text, start, end, timingSource, confidence } of rawWords) {
    const ws = toMs(start), we = toMs(end);
    if (!["measured-asr", "estimated"].includes(timingSource) ||
      !Number.isFinite(ws) || !Number.isFinite(we) || ws < cursor || we <= ws || we > endMs) return null;
    words.push({ text, startMs: ws, endMs: we, timingSource, ...(confidence !== undefined && { confidence }) });
    cursor = we;
  }
  return words;
}

function captionCueOverrides(scene, authored, captionCueTime, errors) {
  const overrides = new Map();
  for (const [cue, override] of Object.entries(authored?.captionCues ?? {})) {
    const label = `scene "${scene.id}" captionCues."${cue}"`;
    if (!Object.hasOwn(authored.cues ?? {}, cue)) {
      errors.push(`${label}: unknown cue "${cue}"`);
      continue;
    }
    const { t, error } = captionCueTime(authored.cues[cue], scene);
    const cueTime = t + Number.EPSILON * Math.max(1, scene.duration, Math.abs(t));
    const index = scene.lines.findIndex((line) => line.start <= cueTime && cueTime < line.end);
    if (error || index < 0) errors.push(`${label}: ${error ?? "cue is outside a caption line"}`);
    else if (overrides.has(index)) errors.push(`${label}: multiple overrides target caption line ${index + 1}`);
    else overrides.set(index, override);
  }
  return overrides;
}

export function compileCaptions(scenes, config, {
  place = placeCaptions, speechPauses, spokenWords, spokenWordTiming, captionEmphasis, captionScenes, captionCueTime, aspect = "16:9", errors = [], ...layout
}) {
  const style = config?.style ?? "line";
  const preset = config?.preset;
  const bilingual = bilingualConfig(config?.bilingual, errors);
  const { readingHighlight, wrap, gradient } = config ?? {};
  const track = { enabled: config?.enabled !== false, style, ...(preset !== undefined && { preset }),
    ...(readingHighlight !== undefined && { readingHighlight }), ...(wrap !== undefined && { wrap }),
    ...(gradient !== undefined && { gradient }),
    ...(bilingual && { bilingual }) };
  const placement = {
    ...layout, ...(preset !== undefined && { preset }),
    ...(bilingual && { bilingual, wrap }),
  };
  if (config?.external !== undefined) {
    let imported;
    try { imported = importCaptions(config.external, scenes, layout); }
    catch (error) {
      errors.push(`captions.external (${config.external?.file ?? "no file"}): ${error.message}`);
      return { ...track, items: [] };
    }
    const byScene = new Map(scenes.map((scene) => [scene.id, []]));
    for (const item of imported.items) byScene.get(item.scene).push(item);
    for (const scene of scenes) {
      const lines = byScene.get(scene.id);
      const authored = captionScenes?.get(scene.id);
      const translations = bindTranslations(scene, authored, aspect, bilingual, errors, lines);
      const phrases = authored?.captionEmphasis ?? captionEmphasis?.get(scene.id);
      for (const [index, item] of lines.entries()) {
        const emphasis = phrases?.length ? captionEmphasisSpans(item.text, phrases) : undefined;
        if (emphasis?.length) item.emphasis = emphasis;
        if (authored?.captionPreset !== undefined && authored.captionPreset !== preset) item.preset = authored.captionPreset;
        if (style !== "line") item.style = "line";
        const entry = translations.get(index);
        if (entry) item.translation = translationFor(item, entry, scene, config, bilingual, layout);
      }
    }
    place(scenes, imported.items, { ...placement, wrap });
    return { ...track, ...imported };
  }
  const pageConfig = style === "word-cards" ? { width: layout.width, height: layout.height, captions: config } : undefined;
  const items = scenes.flatMap((scene) => {
    const offset = scene.from / layout.fps;
    const toMs = (t) => Math.round((offset + t) * 1000);
    const pauses = (scene.lines.length ? speechPauses?.(scene) ?? [] : []).map(([lo, hi]) => [toMs(lo), toMs(hi)]);
    const authored = captionScenes?.get(scene.id);
    const phrases = authored?.captionEmphasis ?? captionEmphasis?.get(scene.id);
    const overrides = captionCueOverrides(scene, authored, captionCueTime, errors);
    const translations = bindTranslations(scene, authored, aspect, bilingual, errors);
    return scene.lines.map((line, lineIndex) => {
      const override = overrides.get(lineIndex);
      const imported = line.lineTimingSource === "imported-line";
      const lineStyle = imported ? "line" : override?.style ?? authored?.captionStyle ?? style;
      const inlineCards = style !== "word-cards" && lineStyle === "word-cards";
      const linePreset = override?.preset ?? authored?.captionPreset ?? preset;
      const startMs = toMs(line.start), endMs = toMs(line.end);
      const timing = imported ? undefined : spokenWordTiming?.(scene, lineIndex);
      const labelEstimate = (words) => timing && words
        ? words.map((word) => ({ ...word, timingSource: "estimated" })) : words;
      const aligned = imported ? null : timing
        ? compileAlignedWords(timing.words, line.text, startMs, endMs, toMs)
        : compileSpokenWords(spokenWords?.(scene, lineIndex), line.text, startMs, endMs, toMs);
      const words = imported ? undefined : timing && aligned ? aligned : labelEstimate(aligned ?? estimateWords(line.text, startMs, endMs, pauses));
      const cardSilences = !imported && (pageConfig || inlineCards) ? clipPauses(pauses, startMs, endMs) : [];
      const cardWords = aligned ? words : (pageConfig && cardSilences.length
        ? labelEstimate(estimateWords(line.text, startMs, endMs, cardSilences, pageConfig)) : words);
      const pages = pageConfig && buildCaptionPages(line.text, cardWords, pageConfig);
      const emphasis = phrases?.length ? captionEmphasisSpans(line.text, phrases) : undefined;
      const item = {
        scene: scene.id, text: line.text, start: startMs / 1000, end: endMs / 1000,
        ...(lineStyle !== style && { style: lineStyle }),
        ...(linePreset !== preset && { preset: linePreset }),
        ...(imported && { lineTimingSource: "imported-line" }),
        ...(timing && { wordTiming: aligned || !timing.words
          ? { status: timing.status, coverage: timing.coverage, ...(timing.reason && { reason: timing.reason }) }
          : { status: "not-covered", coverage: 0, reason: "invalid-aligned-words" } }),
        ...(words && { words }),
        ...(pages && { pages }),
        ...((pages || (inlineCards && words)) && cardSilences.length && { cardSilences }),
        ...(emphasis?.length && { emphasis }),
      };
      const entry = translations.get(lineIndex);
      if (entry) item.translation = translationFor(item, entry, scene, config, bilingual, layout);
      return item;
    });
  });
  place(scenes, items, placement);
  return { ...track, items };
}
