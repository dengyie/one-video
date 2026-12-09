import { createHash } from "node:crypto";
import { join } from "node:path";
import { narrationLineKey } from "../audio/narration.mjs";
import { captionTokenCuts } from "../captions/lines.mjs";
import { PUBLIC_API_BASE } from "../core/http.mjs";
import { readJson, UserError } from "../core/project.mjs";
import { fileSha256, normalizeChineseNumerals } from "./pronunciation.mjs";
import { transcribeAudio, transcriptionSettingsKey } from "./transcribe.mjs";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const measured = "measured-asr";
const estimated = "estimated";
const maxGroup = 16;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ms = (seconds) => Math.round(seconds * 1000);
const canonical = (text) => normalizeChineseNumerals(text.normalize("NFKC").toLowerCase().replace(/\s+/gu, ""))
  .replace(/⁄/gu, "/")
  .replace(/(?<!\d)\.|\.(?!\d)|[+-](?!\d)/gu, "")
  .replace(/[^\p{L}\p{M}\p{N}\p{Sc}%.+/\-]/gu, "");

export function wordTimingConfig(config) {
  const raw = config?.tts?.wordTiming;
  if (!raw || raw.enabled === false) return null;
  const settings = { provider: "whisper-local", model: "whisper-1", language: "zh", baseUrl: PUBLIC_API_BASE,
    minConfidence: 0.6, minCoverage: 0.5, ...raw };
  if (!["whisper-local", "openai-api", "transcript"].includes(settings.provider)) {
    throw new UserError("tts.wordTiming.provider: use whisper-local, openai-api, or transcript");
  }
  return settings;
}

function captionTokens(text) {
  const { protectedCuts } = captionTokenCuts(text, Infinity, true);
  for (const { 0: fraction, index } of text.matchAll(/[\d０-９]+\s*[/／⁄]\s*[\d０-９]+/gu)) {
    for (let i = index + 1; i < index + fraction.length; i++) protectedCuts.add(i);
  }
  const cuts = [...segmenter.segment(text)].filter(({ index, isWordLike }) => isWordLike && !protectedCuts.has(index))
    .map(({ index }) => index).slice(1);
  const edges = [0, ...cuts, text.length];
  return edges.slice(1).map((end, i) => text.slice(edges[i], end)).filter(Boolean);
}

function matchTokens(tokens, words, minConfidence, sceneConfidence) {
  const n = tokens.length, m = words.length;
  const expected = tokens.map(canonical);
  const observed = words.map((w) => canonical(w.text));
  const scores = words.map((w) => w.confidence ?? sceneConfidence);
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const choices = Array.from({ length: n }, () => Array(m));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const skipWord = dp[i][j + 1] >= dp[i + 1][j];
      dp[i][j] = skipWord ? dp[i][j + 1] : dp[i + 1][j];
      const consider = (a, b, confidence) => {
        // Maximize covered display tokens first, then favor individual measured boundaries.
        const score = (a - i) * (n + 1) + 1 + dp[a][b];
        if (score > dp[i][j]) {
          dp[i][j] = score;
          choices[i][j] = { a, b, confidence };
        }
      };
      if (!expected[i] || !(scores[j] >= minConfidence && scores[j] <= 1)) continue;
      let confidence = 1;
      for (let b = j + 1; b <= Math.min(m, j + maxGroup); b++) {
        confidence = Math.min(confidence, scores[b - 1] ?? -1);
        if (confidence < minConfidence || scores[b - 1] > 1 || !observed[b - 1]) break;
        if (canonical(words.slice(j, b).map((w) => w.text).join("")) === expected[i]) consider(i + 1, b, confidence);
      }
      for (let a = i + 2; a <= Math.min(n, i + maxGroup); a++) {
        if (canonical(tokens.slice(i, a).join("")) === observed[j]) consider(a, j + 1, scores[j]);
      }
    }
  }
  const matches = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    const choice = choices[i][j];
    if (choice) {
      const { a, b, confidence } = choice;
      matches.push({ i, a, start: ms(words[j].start), end: ms(words[b - 1].end), confidence });
      i = a;
      j = b;
    } else if (dp[i][j + 1] >= dp[i + 1][j]) j++;
    else i++;
  }
  return matches;
}

function alignLine(line, words, { minConfidence, minCoverage }, sceneConfidence) {
  const fallback = (reason, coverage = 0) => ({ status: "not-covered", reason, coverage });
  if (!words.length) return fallback("no-in-window-words");
  if (words.some((w, i) => ms(w.end) <= ms(w.start) || (i > 0 && words[i - 1].end > w.start))) {
    return fallback("invalid-word-intervals");
  }
  const tokens = captionTokens(line.text);
  const matches = matchTokens(tokens, words, minConfidence, sceneConfidence);
  const coverage = tokens.length ? matches.reduce((sum, m) => sum + m.a - m.i, 0) / tokens.length : 0;
  if (!coverage || coverage < minCoverage) return fallback("insufficient-confident-match", coverage);

  const aligned = [];
  let index = 0, start = ms(line.start);
  for (const anchor of [...matches, { i: tokens.length, start: ms(line.end) }]) {
    const count = anchor.i - index;
    const room = anchor.start - start;
    if (room < count) return fallback("no-room-for-interpolation", coverage);
    for (let k = 0; k < count; k++) {
      aligned.push({ text: tokens[index + k], start: (start + Math.floor(room * k / count)) / 1000,
        end: (start + Math.floor(room * (k + 1) / count)) / 1000, timingSource: estimated });
    }
    if (anchor.a !== undefined) {
      aligned.push({ text: tokens.slice(anchor.i, anchor.a).join(""), start: anchor.start / 1000,
        end: anchor.end / 1000, timingSource: measured, confidence: anchor.confidence });
      index = anchor.a;
      start = anchor.end;
    }
  }
  return { status: coverage === 1 ? "measured" : "partial", coverage, words: aligned };
}

export function alignWordTiming(lines, transcript, settings) {
  const uncovered = (reason) => ({ status: "not-covered", coverage: 0, reason });
  const fallback = (reason) => lines.map((line) => uncovered(line.lineTimingSource === "imported-line" ? "imported-line" : reason));
  if (!transcript?.words?.length) return fallback(transcript?.text ? "no-word-timestamps" : "provider-unavailable");
  if (transcript.wordTimingSource !== measured) return fallback("unverified-word-source");
  if (transcript.confidence != null && !(transcript.confidence >= settings.minConfidence && transcript.confidence <= 1)) {
    return fallback("low-transcript-confidence");
  }
  const words = transcript.words.filter((w) => typeof w.text === "string" && Number.isFinite(w.start) && Number.isFinite(w.end));
  return lines.map((line) => line.lineTimingSource === "imported-line" ? uncovered("imported-line") : alignLine(line,
    words.filter((w) => w.start >= line.start && w.start < line.end && w.end <= line.end),
    settings, transcript.confidence));
}

export async function prepareWordTiming(project, timings, { context, cachedOnly = false, retryWordTiming = false, transcribeWords = transcribeAudio } = {}) {
  const settings = wordTimingConfig(project.config);
  if (!settings) return;
  const previous = project.paths.timings ? readJson(project.paths.timings, null) : null;
  const settingsKey = digest([1, transcriptionSettingsKey(settings), settings.minConfidence, settings.minCoverage, context?.spendPolicy, cachedOnly]);
  let remoteFailure;
  for (const [sceneId, take] of Object.entries(timings.scenes)) {
    if (!take.file || !take.lines.some((line) => line.lineTimingSource !== "imported-line")) continue;
    const wavPath = project.p("public", take.file);
    const old = previous?.scenes?.[sceneId];
    const linesKey = narrationLineKey(take.lines);
    let wavSha256;
    try { wavSha256 = fileSha256(wavPath); } catch { /* An unreadable WAV cannot supply measured timestamps. */ }
    const transcribe = async (refresh) => {
      if (!wavSha256) return;
      try {
        return await transcribeWords(wavPath, { ...settings, wordTiming: true, cachedOnly, refresh, sceneId, wavSha256,
          cacheDir: project.paths.linesDir && join(project.paths.linesDir, ".asr"), projectRoot: project.root, project, context, remoteFailure });
      } catch {
        return { text: "" };
      }
    };
    const sidecar = settings.provider === "transcript";
    let transcript = sidecar ? await transcribe(false) : undefined;
    const reportKey = sidecar ? digest([settingsKey, transcript]) : settingsKey;
    const current = wavSha256 && old?.wordTiming?.wavSha256 === wavSha256 && old.wordTiming.settingsKey === reportKey &&
      old.wordTiming.linesKey === linesKey;
    if (current && (sidecar || !retryWordTiming || old.wordTiming.status === "complete")) {
      take.wordTiming = old.wordTiming;
      continue;
    }
    if (!sidecar) transcript = await transcribe(Boolean(current && retryWordTiming && !cachedOnly));
    if (transcript?.remoteFailed) remoteFailure = "previous scene transcription failed";
    const lines = alignWordTiming(take.lines, transcript, settings);
    const status = lines.every((line) => line.status === "measured") ? "complete"
      : lines.some((line) => line.words) ? "partial" : "not-covered";
    take.wordTiming = { status, provider: transcript?.provider ?? settings.provider, settingsKey: reportKey, linesKey,
      ...(wavSha256 && { wavSha256 }), lines };
  }
}
