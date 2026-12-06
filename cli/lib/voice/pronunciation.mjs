// Narration pronunciation acceptance & spoken-to-caption alignment.
// Verifies that synthesized narration actually says the script's numbers, units, years,
// proper nouns, lexicon readings and negations, and aligns caption timings to what was spoken.
// Anything transcription cannot judge (naturalness, emotion, prosody, timbre) is explicitly
// reported as not_covered.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeForMatch, speakable } from "../core/text.mjs";
import { PUBLIC_API_BASE } from "../core/http.mjs";
import { transcribeAudio, transcriptionSettingsKey } from "./transcribe.mjs";

export const ACCEPTANCE_DEFAULTS = Object.freeze({
  provider: "auto",
  model: "whisper-1",
  baseUrl: PUBLIC_API_BASE,
  keyEnv: "MANGO_API_KEY",
  language: "zh",
  alignCaptions: true,
  minConfidence: 0.6,
  properNouns: [],
});

export const NOT_COVERED_ASPECTS = Object.freeze([
  { id: "naturalness", status: "not_covered", reason: "Transcription and alignment cannot judge vocal naturalness; verify by listening or blind review." },
  { id: "emotion", status: "not_covered", reason: "Transcription and alignment cannot judge emotional tone or expressiveness; verify by listening or blind review." },
  { id: "prosody-stress", status: "not_covered", reason: "Transcription and alignment cannot judge emphasis, phrasing, or pause musicality; verify by listening or blind review." },
  { id: "timbre-consistency", status: "not_covered", reason: "Transcription cannot judge speaker timbre consistency across scenes; verify by listening." },
]);

export const notCoveredAspects = () => NOT_COVERED_ASPECTS.map((entry) => ({ ...entry }));

export function acceptanceConfig(config) {
  const raw = config?.tts?.acceptance;
  if (!raw || raw === false) return null;
  if (raw === true) return { enabled: true, ...ACCEPTANCE_DEFAULTS, properNouns: [] };
  if (raw.enabled === false) return null;
  return {
    enabled: true,
    ...ACCEPTANCE_DEFAULTS,
    ...(config?.tts?.baseUrl && { baseUrl: config.tts.baseUrl }),
    ...(config?.tts?.keyEnv && { keyEnv: config.tts.keyEnv }),
    ...raw,
    properNouns: Array.isArray(raw.properNouns) ? raw.properNouns.filter((s) => typeof s === "string" && s.trim()) : [],
  };
}

const round3 = (x) => Math.round(x * 1000) / 1000;
const round1 = (x) => Math.round(x * 10) / 10;

// --- Chinese numeral normalization ---

const CN_DIGIT = { 零: 0, 〇: 0, "○": 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_SMALL_UNIT = { 十: 10, 百: 100, 千: 1000 };
const CN_DIGIT_CLASS = "零〇○一二两三四五六七八九";
const CN_NUM_CLASS = "零〇○一二两三四五六七八九十百千";

const MAG_FACTOR = { 万亿: 1e12, 亿: 1e8, 万: 1e4, 千: 1e3, 百: 1e2 };
const MAG_PATTERN = "万亿|亿|万|千|百";
const UNIT_PATTERN = "美元|港元|欧元|英镑|日元|人民币|元|%|倍|年|个月|月|日|天|小时|分钟|秒|吨|千克|公斤|克|千米|公里|米|厘米|毫米|升|毫升|千瓦|兆瓦|吉瓦|瓦|度|人|次|家|台|辆|架|颗";

function parseCnInteger(str) {
  if (!str) return null;
  // Pure digit sequence (e.g. "二零二四" -> 2024)
  if (!/[十百千]/.test(str)) {
    let out = "";
    for (const ch of str) {
      if (!(ch in CN_DIGIT)) return null;
      out += String(CN_DIGIT[ch]);
    }
    return Number(out);
  }
  let total = 0;
  let current = 0;
  let sawDigit = false;
  for (const ch of str) {
    if (ch in CN_DIGIT) {
      current = CN_DIGIT[ch];
      sawDigit = true;
    } else if (ch in CN_SMALL_UNIT) {
      const unit = CN_SMALL_UNIT[ch];
      if (!sawDigit) current = 1; // "十" -> 10, "十五" -> 15
      total += current * unit;
      current = 0;
      sawDigit = false;
    } else {
      return null;
    }
  }
  total += current;
  return total;
}

function parseCnDecimal(intPart, fracPart) {
  const intVal = parseCnInteger(intPart);
  if (intVal === null) return null;
  let frac = "";
  for (const ch of fracPart) {
    if (!(ch in CN_DIGIT)) return null;
    frac += String(CN_DIGIT[ch]);
  }
  return `${intVal}.${frac}`;
}

// Convert spoken Chinese numerals and "百分之N" into canonical Arabic forms for comparison.
export function normalizeChineseNumerals(text) {
  if (!text) return "";
  let s = String(text).replace(/％/g, "%");
  // Remove commas inside digits (e.g. 1,000 -> 1000)
  s = s.replace(/(?<=\d),(?=\d)/g, "");
  // "百分之六十一" / "百分之61" / "百分之三点五" -> "61%" / "3.5%"
  s = s.replace(new RegExp(`百分之\\s*([${CN_NUM_CLASS}]+)点([${CN_DIGIT_CLASS}]+)`, "g"), (_, a, b) => {
    const v = parseCnDecimal(a, b);
    return v !== null ? `${v}%` : _;
  });
  s = s.replace(new RegExp(`百分之\\s*([${CN_NUM_CLASS}]+)`, "g"), (_, a) => {
    const v = parseCnInteger(a);
    return v !== null ? `${v}%` : _;
  });
  s = s.replace(/百分之\s*(\d+(?:\.\d+)?)/g, "$1%");
  // 4-digit spoken years: "二零二四年" / "二〇二四年" -> "2024年"
  s = s.replace(new RegExp(`([${CN_DIGIT_CLASS}]{4})\\s*年`, "g"), (_, digits) => {
    const v = parseCnInteger(digits);
    return v !== null ? `${v}年` : _;
  });
  // Spoken decimals: "一点八五" -> "1.85"
  s = s.replace(new RegExp(`([${CN_NUM_CLASS}]+)点([${CN_DIGIT_CLASS}]+)`, "g"), (_, a, b) => {
    const v = parseCnDecimal(a, b);
    return v !== null ? v : _;
  });
  // Compound Chinese numerals containing 十/百/千 (e.g. "一百二十", "三十六", "三千五百")
  s = s.replace(new RegExp(`([${CN_NUM_CLASS}]*[十百千][${CN_NUM_CLASS}]*)`, "g"), (match) => {
    // Avoid turning standalone "千万" or "百般" when not numeric: if match is just "千" or "百" followed by non-number/non-unit, leave it.
    if (/^[百千]$/.test(match)) return match;
    const v = parseCnInteger(match);
    return v !== null ? String(v) : match;
  });
  // Multiplier notation (e.g. "×3" or "3×" -> "3倍"), leaving dimensions like "1920×1080" untouched
  s = s.replace(/(?<!\d)×\s*(\d+(?:\.\d+)?)/g, "$1倍");
  s = s.replace(/(\d+(?:\.\d+)?)\s*×(?!\s*\d)/g, "$1倍");
  // Single Chinese digit directly before a magnitude or unit (e.g. "三倍", "两万", "五年", "两美元")
  s = s.replace(new RegExp(`([${CN_DIGIT_CLASS}])(?=\\s*(?:${MAG_PATTERN}|${UNIT_PATTERN}))`, "g"), (_, d) => String(CN_DIGIT[d]));
  return s;
}

const QUANTITY_RE = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${MAG_PATTERN})?\\s*(${UNIT_PATTERN})?`, "g");

// Extract structured quantity tokens (numbers, magnitudes, units, years, percentages).
export function extractQuantities(text) {
  const norm = normalizeChineseNumerals(text);
  const out = [];
  for (const m of norm.matchAll(QUANTITY_RE)) {
    const numStr = m[1];
    const mag = m[2] ?? "";
    const unit = m[3] ?? "";
    const value = Number(numStr);
    if (!Number.isFinite(value)) continue;
    // Skip bare single digits without units/decimals/magnitudes (e.g. "3个原因" -> structure, not factual claim)
    if (!mag && !unit && Number.isInteger(value) && value < 10 && !numStr.includes(".")) continue;
    const amount = value * (MAG_FACTOR[mag] ?? 1);
    let kind = "number";
    if (!mag && unit === "年" && Number.isInteger(value) && value >= 1000 && value <= 2199) kind = "year";
    else if (unit === "%") kind = "percent";
    else if (unit) kind = "unit";
    out.push({ raw: `${numStr}${mag}${unit}`, value, magnitude: mag, amount, unit, kind });
  }
  return out;
}

const sameNum = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

function compareQuantities(expected, observed, sceneId) {
  const findings = [];
  const n = expected.length;
  const m = observed.length;
  const exact = (e, o) => sameNum(e.amount, o.amount) && e.unit === o.unit;

  // Pass 1: Longest Common Subsequence of exact matches so swapped/reordered values are caught.
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = exact(expected[i], observed[j])
        ? 1 + dp[i + 1][j + 1]
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matchedExp = new Array(n).fill(false);
  const used = new Array(m).fill(false);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (exact(expected[i], observed[j])) {
      matchedExp[i] = true;
      used[j] = true;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }

  const unmatched = expected.filter((_, i) => !matchedExp[i]);

  // Pass 2: diagnose each unmatched expected quantity
  for (const e of unmatched) {
    if (e.kind === "unit" || e.kind === "percent") {
      // Same numeric value/amount, wrong or missing unit (e.g. 120美元 -> 120元)
      const unitMismatch = observed.findIndex((o, i) => !used[i] && (sameNum(e.amount, o.amount) || sameNum(e.value, o.value)) && o.unit !== e.unit);
      if (unitMismatch !== -1) {
        used[unitMismatch] = true;
        const o = observed[unitMismatch];
        findings.push({
          id: "pronunciation-unit",
          severity: "fail",
          category: "unit",
          scene: sceneId,
          expected: e.raw,
          observed: o.raw,
          detail: `expected "${e.raw}", heard "${o.raw}" (wrong unit)`,
        });
        continue;
      }
      const valueMismatch = observed.findIndex((o, i) => !used[i] && o.unit === e.unit);
      if (valueMismatch !== -1) {
        used[valueMismatch] = true;
        const o = observed[valueMismatch];
        findings.push({
          id: "pronunciation-number",
          severity: "fail",
          category: "number",
          scene: sceneId,
          expected: e.raw,
          observed: o.raw,
          detail: `expected "${e.raw}", heard "${o.raw}"`,
        });
        continue;
      }
      findings.push({
        id: e.kind === "unit" ? "pronunciation-unit" : "pronunciation-number",
        severity: "fail",
        category: e.kind,
        scene: sceneId,
        expected: e.raw,
        observed: null,
        detail: `expected "${e.raw}", not heard in transcript`,
      });
    } else if (e.kind === "year") {
      const yearMismatch = observed.findIndex((o, i) => !used[i] && o.kind === "year");
      if (yearMismatch !== -1) {
        used[yearMismatch] = true;
        const o = observed[yearMismatch];
        findings.push({
          id: "pronunciation-year",
          severity: "fail",
          category: "year",
          scene: sceneId,
          expected: e.raw,
          observed: o.raw,
          detail: `expected year "${e.raw}", heard "${o.raw}"`,
        });
      } else {
        findings.push({
          id: "pronunciation-year",
          severity: "fail",
          category: "year",
          scene: sceneId,
          expected: e.raw,
          observed: null,
          detail: `expected year "${e.raw}", not heard in transcript`,
        });
      }
    } else {
      const numMismatch = observed.findIndex((o, i) => !used[i]);
      if (numMismatch !== -1) {
        used[numMismatch] = true;
        const o = observed[numMismatch];
        findings.push({
          id: "pronunciation-number",
          severity: "fail",
          category: "number",
          scene: sceneId,
          expected: e.raw,
          observed: o.raw,
          detail: `expected "${e.raw}", heard "${o.raw}"`,
        });
      } else {
        findings.push({
          id: "pronunciation-number",
          severity: "fail",
          category: "number",
          scene: sceneId,
          expected: e.raw,
          observed: null,
          detail: `expected "${e.raw}", not heard in transcript`,
        });
      }
    }
  }

  // Pass 3: flag unexpected extra quantities spoken in the narration that are not in the script
  for (let i = 0; i < m; i++) {
    if (used[i]) continue;
    const o = observed[i];
    findings.push({
      id: "pronunciation-extra-number",
      severity: "fail",
      category: "number",
      scene: sceneId,
      expected: null,
      observed: o.raw,
      detail: `unexpected spoken quantity "${o.raw}" not in script`,
    });
  }
  return findings;
}

const normTerm = (s) => normalizeForMatch(normalizeChineseNumerals(String(s ?? ""))).toLowerCase();

const LATIN_PROPER_RE = /\b[A-Za-z][A-Za-z0-9]*(?:[.'’-][A-Za-z0-9]+)*\b/g;
const IGNORED_LATIN = new Set(["vs"]);

function compareLexiconAndProperNouns(expectedText, observedText, lexicon = {}, properNouns = [], sceneId, expectedSpeak) {
  const findings = [];
  const normObs = normTerm(observedText);
  const normExp = normTerm(expectedText);
  const normSpeak = expectedSpeak ? normTerm(expectedSpeak) : normExp;
  const checkedTerms = new Set();

  // 1. Lexicon entries present in the script text
  for (const [written, spoken] of Object.entries(lexicon ?? {})) {
    const nw = normTerm(written);
    if (!nw || !normExp.includes(nw)) continue;
    checkedTerms.add(nw);
    const ns = normTerm(spoken);
    if (ns) checkedTerms.add(ns);
    for (const m of String(spoken ?? "").matchAll(LATIN_PROPER_RE)) checkedTerms.add(normTerm(m[0]));
    // If an explicit speak override replaced both the written term and lexicon reading, honor the override.
    if (expectedSpeak && !normSpeak.includes(nw) && (!ns || !normSpeak.includes(ns))) continue;
    if (!normObs.includes(nw) && (!ns || !normObs.includes(ns))) {
      findings.push({
        id: "pronunciation-lexicon",
        severity: "fail",
        category: "lexicon",
        scene: sceneId,
        expected: spoken && spoken !== written ? `${written} (${spoken})` : written,
        observed: null,
        detail: `lexicon term "${written}" (reading "${spoken}") not heard in transcript`,
      });
    }
  }

  // 2. Explicit configured proper nouns present in script text (skipping any replaced by an authored speak override)
  for (const term of properNouns ?? []) {
    const nt = normTerm(term);
    if (!nt || checkedTerms.has(nt) || !normExp.includes(nt)) continue;
    if (expectedSpeak && !normSpeak.includes(nt)) continue;
    checkedTerms.add(nt);
    if (!normObs.includes(nt)) {
      findings.push({
        id: "pronunciation-proper-noun",
        severity: "fail",
        category: "proper-noun",
        scene: sceneId,
        expected: term,
        observed: null,
        detail: `proper noun "${term}" not heard in transcript`,
      });
    }
  }

  // 3. Auto-detected Latin proper nouns / acronyms from what is actually supposed to be spoken
  const latinSource = expectedSpeak ?? expectedText;
  for (const m of String(latinSource ?? "").matchAll(LATIN_PROPER_RE)) {
    const term = m[0];
    const nt = normTerm(term);
    if (nt.length < 2 || IGNORED_LATIN.has(nt) || checkedTerms.has(nt)) continue;
    checkedTerms.add(nt);
    if (!normObs.includes(nt)) {
      findings.push({
        id: "pronunciation-proper-noun",
        severity: "fail",
        category: "proper-noun",
        scene: sceneId,
        expected: term,
        observed: null,
        detail: `proper noun "${term}" not heard in transcript`,
      });
    }
  }

  return findings;
}

const NEGATION_TERMS = ["不是", "没有", "不能", "不会", "不可", "不得", "并非", "从未", "不再", "绝不", "毫不", "无法", "未能"];

function countOccurrences(haystack, needle) {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

function compareNegations(expectedText, observedText, sceneId) {
  const findings = [];
  const exp = normalizeForMatch(expectedText);
  const obs = normalizeForMatch(observedText);
  for (const term of NEGATION_TERMS) {
    const expCount = countOccurrences(exp, term);
    if (!expCount) continue;
    const obsCount = countOccurrences(obs, term);
    if (obsCount < expCount) {
      findings.push({
        id: "pronunciation-negation",
        severity: "fail",
        category: "negation",
        scene: sceneId,
        expected: term,
        observed: null,
        detail: `negation "${term}" missing from spoken narration`,
      });
    }
  }
  return findings;
}

// --- Monotonic transcript-to-caption alignment ---

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });

function segmentRuns(text) {
  const runs = [];
  let prefix = "";
  for (const { segment, isWordLike } of wordSegmenter.segment(text)) {
    if (isWordLike) {
      runs.push({ text: prefix + segment });
      prefix = "";
    } else if (runs.length) runs.at(-1).text += segment;
    else prefix += segment;
  }
  if (!runs.length && text) runs.push({ text });
  return runs;
}

function transcriptCharTimeline(transcript, duration) {
  const tokens = Array.isArray(transcript?.words) && transcript.words.length
    ? transcript.words
    : Array.isArray(transcript?.segments) && transcript.segments.length
      ? transcript.segments
      : [];
  const chars = [];
  for (const tok of tokens) {
    if (!Number.isFinite(tok?.start) || !Number.isFinite(tok?.end) || tok.end < tok.start) continue;
    const start = Math.max(0, Math.min(duration ?? tok.end, tok.start));
    const end = Math.max(start, Math.min(duration ?? tok.end, tok.end));
    const norm = [...normTerm(tok.text ?? "")];
    if (!norm.length) continue;
    const step = (end - start) / norm.length;
    const conf = Number.isFinite(tok.confidence) ? tok.confidence : (Number.isFinite(transcript.confidence) ? transcript.confidence : 1);
    for (let i = 0; i < norm.length; i++) {
      chars.push({ ch: norm[i], start: start + i * step, end: start + (i + 1) * step, confidence: conf });
    }
  }
  return chars;
}

// Monotonic LCS alignment between expected char array E and observed char array T.
// Returns array of length E.length where entry i is the matched index in T or -1.
function alignCharSequences(E, T) {
  const n = E.length;
  const m = T.length;
  const map = new Array(n).fill(-1);
  if (!n || !m) return map;
  // Standard LCS DP table (Uint16Array per row is compact and fast for scene-length narration)
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const ei = E[i].ch;
    const row = dp[i];
    const next = dp[i + 1];
    for (let j = m - 1; j >= 0; j--) {
      if (ei === T[j].ch) row[j] = next[j + 1] + 1;
      else row[j] = next[j] >= row[j + 1] ? next[j] : row[j + 1];
    }
  }
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (E[i].ch === T[j].ch) {
      map[i] = j;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return map;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

// Align caption line spans (and per-word timings) to what was actually spoken in the transcript.
export function alignCaptionsToTranscript(lines, transcript, duration, { minConfidence = ACCEPTANCE_DEFAULTS.minConfidence } = {}) {
  if (!Array.isArray(lines) || !lines.length) {
    return { applied: false, mode: "fallback-pauses", confidence: 0, matchRatio: 0, reason: "no caption lines" };
  }
  const tChars = transcriptCharTimeline(transcript, duration);
  if (!tChars.length) {
    return { applied: false, mode: "fallback-pauses", confidence: 0, matchRatio: 0, reason: "transcript has no word or segment timestamps" };
  }

  const lineRuns = lines.map((line) => segmentRuns(line.text));
  const eChars = [];
  for (let li = 0; li < lines.length; li++) {
    const runs = lineRuns[li];
    for (let ri = 0; ri < runs.length; ri++) {
      const chars = [...normTerm(runs[ri].text)];
      for (const ch of chars) eChars.push({ ch, li, ri });
    }
  }
  if (!eChars.length) {
    return { applied: false, mode: "fallback-pauses", confidence: 0, matchRatio: 0, reason: "no alignable characters in caption lines" };
  }

  const mapping = alignCharSequences(eChars, tChars);
  let matched = 0;
  let confSum = 0;
  for (let i = 0; i < mapping.length; i++) {
    if (mapping[i] !== -1) {
      matched++;
      confSum += tChars[mapping[i]].confidence;
    }
  }
  const matchRatio = matched / eChars.length;
  const meanTokenConf = matched ? confSum / matched : 0;
  const overallConf = Math.min(matchRatio, meanTokenConf, Number.isFinite(transcript?.confidence) ? transcript.confidence : 1);

  if (overallConf < minConfidence) {
    return {
      applied: false,
      mode: "fallback-pauses",
      confidence: round3(overallConf),
      matchRatio: round3(matchRatio),
      reason: `alignment confidence ${overallConf.toFixed(2)} is below threshold ${minConfidence}`,
    };
  }

  // Group matched timestamps per line and per run
  const lineMatches = lines.map(() => []);
  const runMatches = lineRuns.map((runs) => runs.map(() => []));
  for (let i = 0; i < eChars.length; i++) {
    const ti = mapping[i];
    if (ti === -1) continue;
    const { li, ri } = eChars[i];
    lineMatches[li].push(tChars[ti]);
    runMatches[li][ri].push(tChars[ti]);
  }
  if (lineMatches.some((m) => !m.length)) {
    return {
      applied: false,
      mode: "fallback-pauses",
      confidence: round3(overallConf),
      matchRatio: round3(matchRatio),
      reason: "one or more caption lines had no matched spoken timestamps",
    };
  }

  const maxDur = Number.isFinite(duration) && duration > 0 ? duration : Math.max(...tChars.map((c) => c.end), ...lines.map((l) => l.end ?? 0));
  const alignedLines = [];
  const shiftsMs = [];
  let cursor = 0;

  for (let li = 0; li < lines.length; li++) {
    const m = lineMatches[li];
    const rawStart = m[0].start;
    const rawEnd = m.at(-1).end;
    const start = round3(Math.max(cursor, Math.min(maxDur, rawStart)));
    const end = round3(Math.max(start, Math.min(maxDur, rawEnd)));
    cursor = end;

    if (Number.isFinite(lines[li].start)) shiftsMs.push(Math.abs(start - lines[li].start) * 1000);
    if (Number.isFinite(lines[li].end)) shiftsMs.push(Math.abs(end - lines[li].end) * 1000);

    // Build per-run spoken word timings inside [start, end], interpolating unmatched runs smoothly
    const runs = lineRuns[li];
    const rawWords = runs.map((run, ri) => {
      const rm = runMatches[li][ri];
      return rm.length
        ? { text: run.text, start: Math.max(start, rm[0].start), end: Math.min(end, rm.at(-1).end), matched: true }
        : { text: run.text, start: null, end: null, matched: false };
    });

    // Fill any unmatched runs by interpolating between neighboring anchors
    let idx = 0;
    while (idx < rawWords.length) {
      if (rawWords[idx].matched) { idx++; continue; }
      let next = idx;
      while (next < rawWords.length && !rawWords[next].matched) next++;
      const spanStart = idx > 0 ? rawWords[idx - 1].end : start;
      const spanEnd = next < rawWords.length ? rawWords[next].start : end;
      const gap = Math.max(0, spanEnd - spanStart);
      const count = next - idx;
      for (let k = 0; k < count; k++) {
        rawWords[idx + k].start = spanStart + (gap * k) / count;
        rawWords[idx + k].end = spanStart + (gap * (k + 1)) / count;
      }
      idx = next;
    }

    // Ensure strictly non-decreasing monotonic word spans inside [start, end]
    let wCursor = start;
    const words = rawWords.map((w, k) => {
      const ws = round3(Math.max(wCursor, Math.min(end, w.start)));
      const we = round3(k === rawWords.length - 1 ? Math.max(ws, end) : Math.max(ws, Math.min(end, w.end)));
      wCursor = we;
      return { text: w.text, start: ws, end: we };
    });

    alignedLines.push({
      ...lines[li],
      start,
      end,
      words,
    });
  }

  return {
    applied: true,
    mode: "transcript",
    confidence: round3(overallConf),
    matchRatio: round3(matchRatio),
    maxShiftMs: round1(shiftsMs.length ? Math.max(...shiftsMs) : 0),
    p90ShiftMs: round1(percentile(shiftsMs, 0.9)),
    lines: alignedLines,
  };
}

// Verify one scene's spoken transcript against its script text, lexicon, and proper nouns.
export function verifyScenePronunciation({
  sceneId = "scene",
  text,
  lines = [],
  speak,
  lexicon = {},
  properNouns = [],
  transcript,
  duration,
  minConfidence = ACCEPTANCE_DEFAULTS.minConfidence,
  alignCaptions = false,
} = {}) {
  const notCovered = notCoveredAspects();
  const expectedText = text ?? lines.map((l) => l.text).join("");
  const expectedSpeak = speak ?? speakable(expectedText, lexicon);

  if (!transcript || typeof transcript.text !== "string" || !transcript.text.trim()) {
    return {
      scene: sceneId,
      status: "not_covered",
      coverage: "not_covered",
      confidence: null,
      reason: transcript?.reason ?? "No transcript available for the delivered narration audio.",
      findings: [],
      notCovered,
      alignment: { applied: false, mode: "fallback-pauses", confidence: 0, matchRatio: 0 },
    };
  }

  const observedText = transcript.text.trim();
  const confidence = Number.isFinite(transcript.confidence) ? round3(transcript.confidence) : null;
  const expectedQuantities = extractQuantities(speak ?? expectedText);
  const observedQuantities = extractQuantities(observedText);

  const findings = [
    ...compareQuantities(expectedQuantities, observedQuantities, sceneId),
    ...compareLexiconAndProperNouns(expectedText, observedText, lexicon, properNouns, sceneId, speak),
    ...compareNegations(expectedText, observedText, sceneId),
  ];

  const alignment = alignCaptions && lines.length
    ? alignCaptionsToTranscript(lines, transcript, duration, { minConfidence })
    : { applied: false, mode: "fallback-pauses", confidence: 0, matchRatio: 0 };

  let status = "pass";
  if (confidence !== null && confidence < minConfidence) status = "needs_human";
  else if (findings.length > 0) status = "fail";

  return {
    scene: sceneId,
    status,
    coverage: "transcript-verified",
    confidence,
    provider: transcript.provider ?? null,
    transcript: observedText,
    ...(status === "needs_human" && { reason: `Transcript confidence ${confidence} is below threshold ${minConfidence}; verify by listening.` }),
    findings,
    notCovered,
    alignment: {
      applied: alignment.applied,
      mode: alignment.mode,
      confidence: alignment.confidence,
      matchRatio: alignment.matchRatio,
      ...(alignment.maxShiftMs !== undefined && { maxShiftMs: alignment.maxShiftMs, p90ShiftMs: alignment.p90ShiftMs }),
      ...(alignment.reason && { reason: alignment.reason }),
    },
    ...(alignment.applied && { alignedLines: alignment.lines }),
  };
}

export const fileSha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

// Run pronunciation acceptance across all narrated scenes of a synthesized timings take.
export async function verifyNarrationTake(project, script, timings, options = {}) {
  const cfg = acceptanceConfig(project.config) ?? (options.verify ? { enabled: true, ...ACCEPTANCE_DEFAULTS, properNouns: [] } : null);
  if (!cfg) return timings;

  const retryUnverified = options.context?.spendPolicy === "standard";
  const settingsKey = transcriptionSettingsKey(cfg);
  const lexicon = { ...(project.config.lexicon ?? {}), ...(script.lexicon ?? {}) };
  const sceneById = new Map((script.scenes ?? []).map((s) => [s.id, s]));
  const summary = {
    status: "pass",
    checkedScenes: 0,
    passedScenes: 0,
    failedScenes: 0,
    needsHumanScenes: 0,
    notCoveredScenes: 0,
    findings: [],
    notCovered: notCoveredAspects(),
  };

  let remoteFailure;
  for (const [sceneId, take] of Object.entries(timings.scenes ?? {})) {
    if (!take?.lines?.length || !take.file) continue;
    summary.checkedScenes++;
    const wavPath = join(project.root, "public", take.file);
    const wavSha256 = existsSync(wavPath) ? fileSha256(wavPath) : null;
    const prevTake = options.prevTimings?.scenes?.[sceneId];
    if (options.cachedOnly && wavSha256 && prevTake?.acceptance?.wavSha256 === wavSha256 &&
        prevTake.acceptance.settingsKey === settingsKey &&
        (!retryUnverified || prevTake.acceptance.status !== "not_covered")) {
      take.acceptance = prevTake.acceptance;
      if (Array.isArray(prevTake.lines) && prevTake.lines.length === take.lines.length &&
          prevTake.lines.every((l, i) => l.text === take.lines[i].text)) {
        take.lines = prevTake.lines;
      }
      if (prevTake.acceptance.status === "pass") summary.passedScenes++;
      else if (prevTake.acceptance.status === "fail") {
        summary.failedScenes++;
        summary.findings.push(...(prevTake.acceptance.findings ?? []));
      } else if (prevTake.acceptance.status === "needs_human") summary.needsHumanScenes++;
      else summary.notCoveredScenes++;
      continue;
    }
    const sceneScript = sceneById.get(sceneId);
    const text = Array.isArray(sceneScript?.lines)
      ? sceneScript.lines.map((l) => (typeof l === "string" ? l : l.text)).join(" ")
      : sceneScript?.narration ?? take.lines.map((l) => l.text).join(" ");
    const hasCustomSpeak = (Array.isArray(sceneScript?.lines) && sceneScript.lines.some((l) => typeof l === "object" && l?.speak))
      || typeof sceneScript?.speak === "string"
      || take.lines.some((l) => l.speak && l.speak !== l.text);
    const speak = Array.isArray(sceneScript?.lines) && sceneScript.lines.some((l) => typeof l === "object" && l?.speak)
      ? sceneScript.lines.map((l) => (typeof l === "string" ? speakable(l, lexicon) : (l.speak ?? speakable(l.text, lexicon)))).join(" ")
      : typeof sceneScript?.speak === "string"
        ? sceneScript.speak
        : hasCustomSpeak
          ? take.lines.map((l) => l.speak ?? speakable(l.text, lexicon)).join(" ")
          : undefined;

    let transcript;
    if (!wavSha256) {
      transcript = { text: "", reason: `missing narration WAV public/${take.file}` };
    } else if (typeof options.transcribe === "function") {
      transcript = await options.transcribe({ sceneId, wavPath, wavSha256, text, lines: take.lines, config: cfg, project });
    } else {
      transcript = await transcribeAudio(wavPath, {
        ...cfg,
        cachedOnly: options.cachedOnly && !retryUnverified,
        sceneId,
        wavSha256,
        cacheDir: project.paths?.linesDir,
        projectRoot: project.root,
        project,
        context: options.context,
        remoteFailure,
      });
      if (transcript?.remoteFailed) remoteFailure = transcript.reason;
    }

    const result = verifyScenePronunciation({
      sceneId,
      text,
      speak,
      lines: take.lines,
      lexicon,
      properNouns: cfg.properNouns,
      transcript,
      duration: take.duration,
      minConfidence: cfg.minConfidence,
      alignCaptions: cfg.alignCaptions !== false,
    });

    if (result.alignedLines) {
      take.lines = result.alignedLines;
    }
    const { alignedLines: _drop, ...recorded } = result;
    take.acceptance = { ...recorded, settingsKey, ...(wavSha256 && { wavSha256 }) };

    if (result.status === "pass") summary.passedScenes++;
    else if (result.status === "fail") {
      summary.failedScenes++;
      summary.findings.push(...result.findings);
    } else if (result.status === "needs_human") summary.needsHumanScenes++;
    else summary.notCoveredScenes++;
  }

  if (summary.failedScenes > 0) summary.status = "fail";
  else if (summary.needsHumanScenes > 0) summary.status = "needs_human";
  else if (summary.checkedScenes > 0 && summary.notCoveredScenes === summary.checkedScenes) summary.status = "not_covered";
  else if (summary.notCoveredScenes > 0) summary.status = "not_covered";
  else summary.status = "pass";

  timings.acceptance = summary;
  return timings;
}
