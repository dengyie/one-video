// Narration TTS. Default unit "scene": one call per scene so the voice keeps natural prosody
// across sentences; caption lines are then placed on the pauses found in that audio.
// Unit "line" synthesizes every caption line separately (exact timing, choppier delivery).
// A designed or cloned voice (`tts.design` / `tts.ref`): every scene is spoken by the voiceclone
// model in the voice of one reference clip — a clip the voicedesign model makes once from a
// description of the speaker (cached by that description), or a recording of the project's own.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readWav, toMono, trimSilence, shortenPauses, concatWithGaps, findPauses, timeStretch, writeWav } from "../audio/wav.mjs";
import { speakable, spokenLength } from "../core/text.mjs";
import { sceneLines } from "../captions/lines.mjs";
import { log, readJson, warn, UserError } from "../core/project.mjs";
import { meteredRequest, projectCosts } from "../core/costs.mjs";
import { requireFreeRoute } from "../core/production.mjs";
import { request } from "../core/http.mjs";
import { integratedLoudness, normalizeLoudness } from "../audio/loudness.mjs";
import { synthesize, TtsUnavailable, voiceProviders } from "./providers.mjs";
import { FISH_LEGACY_DEFAULT_VOICE, FISH_MODEL, FISH_MODELS, FISH_PROVIDER, FISH_RELAY_BASE, FISH_RELAY_PROVIDER, FISH_VOICE, FISH_VOICE_PRESETS } from "./fish.mjs";
import { QWEN3_MODEL, QWEN3_PROVIDER, QWEN3_REVISION } from "./qwen3.mjs";
import { acceptanceConfig, verifyNarrationTake } from "./pronunciation.mjs";

export { chatRequest } from "./providers.mjs";

export const TTS_DEFAULTS = {
  baseUrl: "https://api.mangoqwq.com/v1",
  model: "mimo-v2.5-tts",
  voice: "mimo_default",
  protocol: "chat",
  unit: "scene",
  keyEnv: "MANGO_API_KEY",
  sampleRate: 24000,
  concurrency: 3,
  pause: { sentence: 0.32, clause: 0.16 },
  leadIn: 0.15,
  tail: 0.35,
  // Narration is normalized as a whole (one gain for every scene) to this integrated loudness.
  loudness: -16,
  designModel: "mimo-v2.5-tts-voicedesign",
  cloneModel: "mimo-v2.5-tts-voiceclone",
  // What the designed speaker reads for the reference clip: varied tones, natural pauses.
  designText: "那天晚上，风一阵比一阵紧。我站在窗边，看着远处那点灯光，忽明忽暗的……说实话，我心里也没底。可是天总会亮的，对吧？",
};

// Pace applied after synthesis (pitch kept): a designed or cloned voice takes its pace from the
// speaker it imitates, and a style hint barely moves it. `tempo: "auto"` measures every scene and,
// when one falls outside the rate band, speeds the narration up (or slows it down) by one factor
// for the whole film, within these limits; a number applies that factor as is.
export const TEMPO_RANGE = [0.8, 1.5];
const AUTO_TEMPO = [0.85, 1.35];
const BAND = [3.5, 6.2]; // the rate gate's default syllablesPerSec

// The tempo marks the timing hashes (so changing it re-times the captions) but not the cached
// synthesis, which stays the voice's own pace.
const tempoTag = (t) => (t.tempo === undefined || t.tempo === 1 ? "" : t.tempo === "auto" ? "~tauto" : `~t${Math.round(t.tempo * 100)}`);

// The single factor "auto" applies, from each scene's syllables/s: lifts the slowest scene just
// inside the band floor without pushing the fastest past the ceiling (or, when one is crowded and
// none slow, the reverse); a narration already inside is left alone.
export function autoTempo(rates, [lo, hi] = BAND) {
  const r = (Array.isArray(rates) ? rates : [rates]).filter((x) => x > 0);
  if (!r.length) return 1;
  const slowest = Math.min(...r), fastest = Math.max(...r);
  let f = 1;
  if (slowest < lo) f = Math.max(1, Math.min((lo * 1.04) / slowest, (hi * 0.97) / fastest));
  else if (fastest > hi) f = Math.min(1, Math.max((hi * 0.96) / fastest, (lo * 1.03) / slowest));
  return Math.round(Math.min(AUTO_TEMPO[1], Math.max(AUTO_TEMPO[0], f)) * 100) / 100;
}

const sha = (...parts) => createHash("sha1").update(parts.join("\u0001")).digest("hex").slice(0, 12);
const referenceHash = (wav) => createHash("sha256").update(wav).digest("hex");
const fishPreset = (voice) => typeof voice === "string" && Object.hasOwn(FISH_VOICE_PRESETS, voice)
  ? FISH_VOICE_PRESETS[voice] : undefined;

export function ttsConfig(config) {
  const raw = config.tts ?? {};
  const t = { ...TTS_DEFAULTS, ...raw };
  t.provider ??= FISH_PROVIDER;
  if (t.provider === FISH_RELAY_PROVIDER || !voiceProviders.get(t.provider, "tts")) {
    throw new UserError(`tts.provider: unknown provider "${t.provider}"`);
  }
  t.pause = { ...TTS_DEFAULTS.pause, ...(config.tts?.pause ?? {}) };
  if (t.fallbacks !== undefined && (!Array.isArray(t.fallbacks) || t.fallbacks.some((f) => f?.provider !== QWEN3_PROVIDER))) {
    throw new UserError(`tts.fallbacks: expected an array of ${QWEN3_PROVIDER} configurations`);
  }
  if (t.fallbackVoice !== undefined && t.provider !== FISH_PROVIDER &&
      (t.provider !== "mango" || !(t.design || t.ref) || typeof t.fallbackVoice !== "string" || !t.fallbackVoice.trim())) {
    throw new UserError("tts.fallbackVoice: set a nonempty stock voice name with tts.design or tts.ref");
  }
  if (t.tempo !== undefined && t.tempo !== "auto" && !(typeof t.tempo === "number" && t.tempo >= TEMPO_RANGE[0] && t.tempo <= TEMPO_RANGE[1])) {
    throw new UserError(`tts.tempo: "auto" or a factor ${TEMPO_RANGE.join("–")} (1.15 = 15% faster), not ${JSON.stringify(t.tempo)}`);
  }
  // A cloned voice: the clone model speaks, and the voice is named by its reference so changing
  // the description (or pointing at another recording) re-synthesizes every scene.
  if (t.provider === FISH_PROVIDER) {
    const relay = raw.provider === FISH_PROVIDER && typeof raw.model === "string" &&
      (raw.model === "relay" || raw.model.startsWith("relay/"));
    const selectFishModel = raw.provider === FISH_PROVIDER || FISH_MODELS.includes(raw.model);
    const model = relay ? (raw.model === "relay" ? FISH_MODEL : raw.model.slice("relay/".length))
      : (selectFishModel ? raw.model : undefined) ?? FISH_MODEL;
    const preset = fishPreset(raw.voice);
    const referenceId = raw.referenceId ?? preset ?? FISH_VOICE;
    if (!FISH_MODELS.includes(model)) throw new UserError(`Fish Audio tts.model: use ${FISH_MODELS.join(" or ")}`);
    if (typeof referenceId !== "string" || !/^[a-f\d]{32}$/i.test(referenceId)) {
      throw new UserError("Fish Audio tts.referenceId: expected a 32-character voice ID");
    }
    if (t.speed !== undefined && !(typeof t.speed === "number" && t.speed >= 0.5 && t.speed <= 2)) {
      throw new UserError("Fish Audio tts.speed: expected a number from 0.5 to 2");
    }
    const hasQwenRef = typeof t.ref === "string" && t.ref.trim() && typeof t.refText === "string" && t.refText.trim();
    if (!raw.provider) {
      const { model: legacyModel, voice: legacyVoice, ...legacy } = raw;
      t.legacy = ttsConfig({ tts: { ...legacy, ...(legacyModel !== undefined && !selectFishModel && { model: legacyModel }),
        ...(!preset && legacyVoice !== undefined && { voice: legacyVoice }), provider: "mango",
        ref: hasQwenRef && raw.design ? undefined : raw.ref } });
    } else if (t.fallbackVoice !== undefined) {
      throw new UserError("tts.fallbackVoice: use with a Mango design or reference");
    }
    if (relay && (t.keyEnv !== "MANGO_API_KEY" || (t.baseUrl !== FISH_RELAY_BASE && t.baseUrl !== `${FISH_RELAY_BASE}/`))) {
      throw new UserError(`Fish relay uses ${FISH_RELAY_BASE} and MANGO_API_KEY`);
    }
    Object.assign(t, { model, voice: referenceId, referenceId, protocol: relay ? "speech" : "fish",
      provider: relay ? FISH_RELAY_PROVIDER : FISH_PROVIDER, design: undefined,
      voiceTag: undefined, fallbackVoice: undefined, style: undefined, instructions: undefined });
    if (!t.fallbacks?.length && hasQwenRef) t.fallbacks = [{ provider: QWEN3_PROVIDER, device: t.device }];
  } else if (t.provider === QWEN3_PROVIDER) {
    if (t.design || typeof t.ref !== "string" || !t.ref.trim() || typeof t.refText !== "string" || !t.refText.trim()) {
      throw new UserError("Qwen3 TTS requires tts.ref (WAV) and tts.refText (exact transcript), not tts.design");
    }
    if (config.tts?.model !== undefined && config.tts.model !== QWEN3_MODEL) throw new UserError(`Qwen3 TTS uses the pinned model ${QWEN3_MODEL}`);
    if (t.device !== undefined && (typeof t.device !== "string" || !/^(cpu|cuda(:[0-9]+)?)$/.test(t.device))) {
      throw new UserError('tts.device: set "cpu", "cuda", or a CUDA device such as "cuda:0"');
    }
    Object.assign(t, { model: QWEN3_MODEL, revision: QWEN3_REVISION, protocol: "local",
      device: t.device ?? "cpu", voice: `ref:${t.ref}` });
  } else if (t.design || t.ref) {
    if (t.design && t.ref) throw new UserError("tts: set either design (a described voice) or ref (a recording), not both");
    if (t.protocol !== "chat") throw new UserError("tts: a designed or cloned voice needs protocol chat");
    t.model = config.tts?.model ?? t.cloneModel;
    t.voiceTag = t.design ? `design:${sha(t.designModel, t.design, t.designText)}` : `ref:${t.ref}`;
    t.voice = t.voiceTag;
  }
  return t;
}

export function lineHash(speak, t) {
  if (t.provider === FISH_PROVIDER || t.provider === FISH_RELAY_PROVIDER) {
    return createHash("sha1").update(JSON.stringify([t.provider, t.model, t.referenceId, t.speed, t.sampleRate, speak])).digest("hex").slice(0, 16);
  }
  if (t.provider === QWEN3_PROVIDER) {
    return createHash("sha1").update(JSON.stringify([t.provider, t.model, t.revision, t.referenceSha256, t.refText, t.device, speak])).digest("hex").slice(0, 16);
  }
  return createHash("sha1").update([t.model, t.voice, t.protocol, t.style ?? "", t.instructions ?? "", t.speed ?? "", speak].join("\u0001")).digest("hex").slice(0, 16);
}

// What one scene asks the TTS for. Lines derived from the narration speak the narration itself,
// so its own punctuation (？！) shapes the delivery; explicit lines are joined with their pauses.
export function sceneSpeech(scene, config, lexicon) {
  const lines = sceneLines(scene, config).map((l) => ({ ...l, speak: l.speak ?? speakable(l.text, lexicon) }));
  if (!lines.length) return { lines, speak: "" };
  const speak = Array.isArray(scene.lines)
    ? lines.map((l) => l.speak.replace(/[，。！？,.!?；;、]$/, "") + (l.pause === "clause" ? "，" : "。")).join("")
    : speakable(scene.narration.replace(/\s*\n\s*/g, ""), lexicon);
  return { lines, speak };
}

// Hash per caption line, as stored in timings. Scene unit: every line of a scene carries the
// scene audio hash plus its index. Compare the line text as well when checking freshness.
export function timingHashes(scene, config, lexicon, t = ttsConfig(config)) {
  const { lines, speak } = sceneSpeech(scene, config, lexicon);
  const tag = tempoTag(t) + (t.fallbackVoice ? `~f${sha(t.fallbackVoice)}` : "");
  if (t.unit === "line") return lines.map((l) => lineHash(l.speak, t) + tag);
  const h = lineHash(speak, t) + tag;
  return lines.map((_, i) => `${h}.${i}`);
}

function stockFallback(t) {
  return { ...t, model: TTS_DEFAULTS.model, voice: t.fallbackVoice, voiceTag: undefined, ref: undefined };
}

function localReference(t, root) {
  if (t.provider !== QWEN3_PROVIDER) return t;
  const file = resolve(root, t.ref);
  if (!existsSync(file)) throw new UserError(`tts.ref: no file ${t.ref} (Qwen3 needs a project-relative WAV)`);
  const referenceWav = readFileSync(file);
  if (referenceWav.subarray(0, 4).toString() !== "RIFF") throw new UserError(`tts.ref: ${t.ref} is not a WAV file`);
  return { ...t, referenceWav, referenceSha256: referenceHash(referenceWav) };
}

function configuredFallbacks(t) {
  return (t.fallbacks ?? []).map((f) => ttsConfig({ tts: { ...t,
    provider: f.provider, ref: f.ref ?? t.ref, refText: f.refText ?? t.refText, device: f.device,
    model: undefined, design: undefined, voiceTag: undefined, fallbackVoice: undefined, fallbacks: undefined,
    referenceId: undefined, legacy: undefined,
  } }));
}

function fallbackCandidates(t) {
  const chain = configuredFallbacks(t).map((config) => ({ config }));
  const mango = t.legacy ?? t;
  const stock = mango.voiceTag && mango.fallbackVoice
    ? [{ config: stockFallback(mango), stock: true, needsUnavailable: Boolean(t.legacy) || !chain.length }] : [];
  return t.legacy ? [{ config: mango }, ...stock, ...chain] : [...chain, ...stock];
}

const matchesVoice = (t, voice) => (voice.provider ?? "mango") === t.provider &&
  voice.model === t.model && voice.voice === t.voice && voice.revision === t.revision;

export function timingVoice(config, voice, root = process.cwd()) {
  const t = ttsConfig(config);
  const implicitFishVoice = config.tts?.referenceId == null && !fishPreset(config.tts?.voice);
  const legacyFishDefault = t.legacy && t.model === FISH_MODEL &&
    (implicitFishVoice || t.referenceId === FISH_LEGACY_DEFAULT_VOICE);
  const recordedPrimary = voice?.fallbackFor ?? voice;
  const primary = legacyFishDefault &&
    recordedPrimary && matchesVoice(t.legacy, recordedPrimary) ? t.legacy : t;
  if (!voice?.fallbackFor) return localReference(primary, root);
  const oldFishFallback = legacyFishDefault && implicitFishVoice && primary === t &&
    matchesVoice({ ...t, voice: FISH_LEGACY_DEFAULT_VOICE }, voice.fallbackFor);
  if (!matchesVoice(primary, voice.fallbackFor) && !oldFishFallback) return null;
  for (const { config: candidate } of fallbackCandidates(primary)) {
    if (!matchesVoice(candidate, voice)) continue;
    const selected = localReference(candidate, root);
    if (!selected.referenceSha256 || (selected.referenceSha256 === voice.reference?.sha256 &&
      selected.device === voice.device && referenceHash(selected.refText) === voice.reference?.transcriptSha256)) return selected;
  }
  return null;
}

export function timingLinesMatch(have, hashes, lines) {
  return have.length === hashes.length && have.every((l, i) => l.hash === hashes[i] && l.text === lines[i].text);
}

// Where the designed voice's reference clip is cached (per description).
export const designFile = (t, linesDir) => join(linesDir, `voice-${t.voiceTag.replace(/^design:/, "")}.wav`);

// The reference clip as the clone model takes it (a data URL), making it first for a design.
export async function voiceRef(t, { root, linesDir }, key, costs) {
  let file;
  if (t.ref) {
    file = join(root, t.ref);
    if (!existsSync(file)) throw new UserError(`tts.ref: no file ${t.ref} (a WAV recording of the voice, 5–30 s, in the project)`);
  } else {
    file = designFile(t, linesDir);
    if (!existsSync(file)) {
      log(`  designing the voice: ${t.design}`);
      const wav = await synthesize(t.designText, { ...t, model: t.designModel, style: t.design, instructions: undefined, refData: undefined, design: true }, key, meteredRequest(costs, "tts", request));
      mkdirSync(linesDir, { recursive: true });
      writeFileSync(file, wav);
    }
  }
  const wav = readFileSync(file);
  if (wav.subarray(0, 4).toString() !== "RIFF") throw new UserError(`voice reference ${file} is not a WAV file`);
  return `data:audio/wav;base64,${wav.toString("base64")}`;
}

// Place n caption lines on one scene clip. Each line boundary is estimated from the share of
// syllables before it, then snapped to a detected pause (dynamic programming keeps boundaries in
// time order, so spans never overlap and each pause is used once); a boundary with no pause nearby
// stays at its estimate.
export function alignLines(weights, duration, pauses, kinds = []) {
  const n = weights.length;
  if (n === 1) return [[0, duration]];
  const total = weights.reduce((a, b) => a + b, 0) || n;
  const inner = pauses.filter(([a, b]) => a > 0.05 && b < duration - 0.05);
  const est = [];
  let acc = 0;
  for (let k = 0; k < n - 1; k++) { acc += weights[k]; est.push((duration * acc) / total); }
  const window = Math.max(0.8, (duration / n) * 0.6);
  const miss = window; // cost of leaving a boundary unsnapped
  const m = inner.length;
  // dp[k][j]: best cost for boundaries 0..k with boundary k using pause j-1 (j = 0: unsnapped).
  // A boundary may only start at or after the previous one ends; leaving every boundary at its
  // (non-decreasing) estimate always satisfies that.
  const INF = Infinity;
  const dp = Array.from({ length: n - 1 }, () => new Array(m + 1).fill(INF));
  const from = Array.from({ length: n - 1 }, () => new Array(m + 1).fill(-1));
  const cutStart = (k, j) => (j > 0 ? inner[j - 1][0] : est[k]);
  const cutEnd = (k, j) => (j > 0 ? inner[j - 1][1] : est[k]);
  const cost = (k, j) => {
    if (j === 0) return miss;
    const [a, b] = inner[j - 1];
    const d = Math.abs((a + b) / 2 - est[k]);
    // Longer pauses are likelier breaks, the more so after a full sentence.
    return d > window ? INF : d - Math.min(0.5, b - a) * (kinds[k] === "sentence" ? 1.5 : 0.8);
  };
  for (let j = 0; j <= m; j++) dp[0][j] = cost(0, j);
  for (let k = 1; k < n - 1; k++) {
    for (let j = 0; j <= m; j++) {
      const c = cost(k, j);
      if (c === INF) continue;
      for (let p = 0; p <= m; p++) {
        if (dp[k - 1][p] === INF || cutStart(k, j) < cutEnd(k - 1, p) || (j > 0 && j === p)) continue;
        const v = dp[k - 1][p] + c;
        if (v < dp[k][j]) { dp[k][j] = v; from[k][j] = p; }
      }
    }
  }
  let j = 0;
  for (let q = 1; q <= m; q++) if (dp[n - 2][q] < dp[n - 2][j]) j = q;
  const pick = new Array(n - 1);
  for (let k = n - 2; k >= 0; k--) { pick[k] = j; j = from[k][j]; }
  const cuts = pick.map((p, k) => (p > 0 ? inner[p - 1] : [est[k], est[k]]));
  const spans = [];
  let start = 0;
  for (let k = 0; k < n; k++) {
    const end = k < n - 1 ? cuts[k][0] : duration;
    spans.push([start, Math.max(start, end)]);
    if (k < n - 1) start = Math.max(end, cuts[k][1]);
  }
  return spans;
}

// Build plan/timings.json from the script. Audio is cached by content hash, so editing one
// scene (or one line, in line unit) re-synthesizes only that part. `cachedOnly` returns null
// instead of synthesizing when some unit is not cached yet (no key needed).
export async function runTts(project, script, options = {}) {
  const recorded = options.only?.length && project.paths.timings
    ? readJson(project.paths.timings, null)?.voice : null;
  if (recorded) {
    const selected = timingVoice(project.config, recorded, project.root);
    if (!selected || !matchesVoice(selected, recorded)) {
      throw new UserError("the recorded narration voice no longer matches this project; rerun without --only to change voices for all narration");
    }
    try {
      return await synthesizeNarration(project, script, selected, options, recorded.fallbackFor);
    } catch (error) {
      if (!(error instanceof ProviderFailure)) throw error;
      throw new UserError(`${error.cause.message}; rerun without --only to use another voice for all narration`);
    }
  }
  const t = ttsConfig(project.config);
  const chain = fallbackCandidates(t);
  const fallbackFor = (previous, stock) => ({ provider: t.provider, model: t.model, voice: t.voice, revision: t.revision,
    ...(t.referenceId && { referenceId: t.referenceId }),
    ...(stock && t.legacy && { mangoClone: { provider: t.legacy.provider, model: t.legacy.model, voice: t.legacy.voice } }),
    ...(previous instanceof TtsUnavailable && { unavailableModel: previous.model }) });
  if ((options.context || t.provider === FISH_RELAY_PROVIDER) && !options.force && !options.dry && !options.only?.length) {
    const stockTake = options.context?.spendPolicy === "free-only" && project.paths.timings
      ? readJson(project.paths.timings, null)?.voice : null;
    for (const { config: candidate, stock } of [{ config: t }, ...chain]) {
      if (stock && (!stockTake?.fallbackFor || !matchesVoice(candidate, stockTake) ||
        stockTake.design !== candidate.design || !timingVoice(project.config, stockTake, project.root) ||
        (t.legacy && Object.hasOwn(stockTake.fallbackFor, "mangoClone") &&
          !matchesVoice(t.legacy, stockTake.fallbackFor.mangoClone ?? {})))) continue;
      const result = await synthesizeNarration(project, script, candidate, {
        ...options, cachedAudioOnly: true, cachedOnly: Boolean(options.context || options.cachedOnly),
      },
        stock ? stockTake.fallbackFor : candidate === t ? undefined : fallbackFor());
      if (result) return result;
    }
    if (t.provider === FISH_RELAY_PROVIDER && options.cachedOnly) return null;
  }
  const failures = [];
  let previous;
  for (const { config: candidate, stock, needsUnavailable } of [{ config: t }, ...chain]) {
    const fallback = candidate !== t;
    if (needsUnavailable && !(previous instanceof TtsUnavailable)) continue;
    try {
      const result = await synthesizeNarration(project, script, candidate,
        fallback ? { ...options, force: stock ? false : options.force } : options,
        fallback ? fallbackFor(previous, stock) : undefined);
      if (fallback) warn(`using ${candidate.provider} (${candidate.model}) for all narration instead of ${t.provider} (${t.model})`);
      return result;
    } catch (error) {
      if (!(error instanceof ProviderFailure)) throw error;
      previous = error.cause;
      failures.push(`${candidate.provider}: ${previous.message}`);
      if (options.only?.length && chain.length) {
        throw new UserError(`${previous.message}; rerun without --only to use a fallback for all narration`);
      }
    }
  }
  if (t.provider === FISH_PROVIDER || t.provider === FISH_RELAY_PROVIDER) {
    throw new UserError(`no usable narration provider: ${failures.join("; ")}`);
  }
  if (previous instanceof TtsUnavailable) {
    const advice = !t.voiceTag ? "retry later or choose another TTS model"
      : !t.fallbackVoice && !chain.length ? "retry later or explicitly set tts.fallbackVoice or tts.fallbacks"
        : "the configured voice chain is unavailable";
    throw new UserError(`${previous.message}; ${advice}`);
  }
  throw previous;
}

class ProviderFailure extends Error {}

async function synthesizeNarration(project, script, t, {
  force = false, only = [], dry = false, cachedOnly = false, cachedAudioOnly = cachedOnly, context, verify = false, transcribe,
}, fallbackFor) {
  const { config, paths } = project;
  try {
    t = localReference(t, project.root);
  } catch (cause) {
    if (cachedAudioOnly) return null;
    throw new ProviderFailure("voice reference unavailable", { cause });
  }
  const lexicon = { ...(config.lexicon ?? {}), ...(script.lexicon ?? {}) };
  const jobs = [];
  const scenes = script.scenes.map((scene) => {
    const { lines, speak } = sceneSpeech(scene, config, lexicon);
    const hashes = timingHashes(scene, config, lexicon, t);
    const lineJobs = lines.map((l, i) => ({ scene: scene.id, text: l.text, speak: l.speak, hash: hashes[i], pause: l.pause }));
    // One synthesis unit per scene, or per line.
    const units = !lines.length ? [] : t.unit === "line"
      ? lineJobs.map((l) => ({ scene: scene.id, label: l.text, speak: l.speak, file: join(paths.linesDir, `${lineHash(l.speak, t)}.wav`) }))
      : [{ scene: scene.id, label: `${lines.length} line(s), ${spokenLength(speak)} syllables`, speak, file: join(paths.linesDir, `${lineHash(speak, t)}.wav`) }];
    // --only limits synthesis to those scenes; the others must already be cached.
    const selected = only.length === 0 || only.includes(scene.id);
    for (const u of units) if (selected && (force || !existsSync(u.file))) jobs.push(u);
    return { id: scene.id, lines: lineJobs, units };
  });

  if (dry) {
    for (const s of scenes) {
      for (const l of s.lines) log(`${s.id}\t${l.pause}\t${l.text}${l.speak !== l.text ? `\t→ ${l.speak}` : ""}`);
      if (t.unit !== "line" && s.units.length) log(`${s.id}\tspeak\t${s.units[0].speak}`);
    }
    log(`${jobs.length} ${t.unit}(s) would be synthesized (voice ${t.voice}, ${t.protocol})`);
    return null;
  }

  if (cachedAudioOnly && jobs.length) return null;
  if (jobs.length) {
    mkdirSync(paths.linesDir, { recursive: true });
    let clips;
    try {
      const [provider] = voiceProviders.candidates("tts", t, { preferred: [t.provider] });
      if (!provider) throw new UserError(`no ${t.provider} adapter supports this narration request`);
      requireFreeRoute(context, provider.cost?.(t) ?? "unknown", `narration ${t.provider}/${t.model} (${jobs.length} missing or forced clips)`);
      const costs = projectCosts(project);
      clips = await provider.run(jobs.map((job) => job.speak), t,
        (key) => voiceRef(t, { root: project.root, linesDir: paths.linesDir }, key, costs), costs,
        force ? undefined : (clip, index) => writeFileSync(jobs[index].file, clip));
    } catch (cause) {
      throw new ProviderFailure("voice provider failed", { cause });
    }
    jobs.forEach((job, i) => {
      writeFileSync(job.file, clips[i]);
      log(`  [${i + 1}/${jobs.length}] ${job.scene}: ${job.label}`);
    });
  } else log("all audio cached");
  const uncached = scenes.flatMap((s) => s.units).filter((u) => !existsSync(u.file));
  if (uncached.length) throw new UserError(`${uncached.length} ${t.unit}(s) outside --only are not synthesized yet (first: scene "${uncached[0].scene}"); run: onevideo tts`);

  const out = { sampleRate: t.sampleRate, voice: { provider: t.provider, model: t.model, voice: t.voice, protocol: t.protocol, unit: t.unit,
    ...((t.provider === FISH_PROVIDER || t.provider === FISH_RELAY_PROVIDER) && { referenceId: t.referenceId }),
    ...(t.revision && { revision: t.revision, device: t.device }),
    ...(t.referenceSha256 && { reference: { file: t.ref, sha256: t.referenceSha256, transcriptSha256: referenceHash(t.refText) } }),
    ...(t.design && { design: t.design }), ...(fallbackFor && { fallbackFor }) }, scenes: {} };
  const prepared = {};
  const maxTempo = t.tempo === "auto" ? AUTO_TEMPO[1] : Math.max(1, t.tempo ?? 1);
  const minSpan = Math.ceil(1000 / (config.fps ?? 30)) / 1000 * maxTempo;
  for (const s of scenes) if (s.lines.length) {
    const raw = s.units.map((u) => trimSilence(toMono(readWav(u.file), t.sampleRate), t.sampleRate));
    if (t.unit === "line") {
      prepared[s.id] = { clips: raw.map((clip) => shortenPauses(clip, t.sampleRate).samples) };
    } else {
      const spans = sceneLineSpans(s, raw[0], t.sampleRate);
      const { samples, timeAt } = shortenPauses(raw[0], t.sampleRate, { preserve: spans, minSpan });
      prepared[s.id] = { clips: [samples], spans: spans.map(([a, b]) => [timeAt(a), timeAt(b)]) };
    }
  }
  const tempo = t.tempo === "auto" ? autoTempo(sceneRates(scenes, prepared, t.sampleRate), config.gates?.syllablesPerSec) : t.tempo ?? 1;
  if (tempo !== 1) {
    log(`  tempo ×${tempo}${t.tempo === "auto" ? " (auto: the voice's own pace is outside the rate band)" : ""}`);
    out.voice.tempo = tempo;
  }
  const joinedById = {};
  const spansById = {};
  for (const s of scenes) {
    if (!s.lines.length) continue;
    const lead = new Float32Array(Math.round(t.leadIn * t.sampleRate));
    const { clips, spans } = prepared[s.id];
    const paced = tempo === 1 ? clips : clips.map((clip) => timeStretch(clip, t.sampleRate, tempo));
    if (t.unit === "line") {
      const gaps = s.lines.map((l, i) => (i === s.lines.length - 1 ? t.tail : t.pause[l.pause] ?? t.pause.sentence));
      const joined = concatWithGaps([lead, ...paced], [0, ...gaps], t.sampleRate);
      joinedById[s.id] = joined;
      spansById[s.id] = joined.spans.slice(1);
    } else {
      const scale = clips[0].length ? paced[0].length / clips[0].length : 1;
      joinedById[s.id] = concatWithGaps([lead, paced[0]], [0, t.tail], t.sampleRate);
      spansById[s.id] = spans.map(([a, b]) => [t.leadIn + a * scale, t.leadIn + b * scale]);
    }
  }
  // One shared gain keeps the voice level consistent between scenes.
  const parts = Object.values(joinedById).map((j) => j.samples);
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (all.set(p, o), o + p.length), 0);
  const measured = integratedLoudness(all, t.sampleRate, { fullScale: 32768 });
  const target = t.loudness === false ? measured : t.loudness;
  let total = 0;
  for (const s of scenes) {
    if (!s.lines.length) {
      out.scenes[s.id] = { file: null, duration: 0, lines: [] };
      continue;
    }
    const joined = joinedById[s.id];
    const samples = Number.isFinite(measured) ? normalizeLoudness(joined.samples, t.sampleRate, { target, measuredOverride: measured, fullScale: 32768 }).samples : joined.samples;
    const rel = `${paths.audioRel ?? "audio"}/${s.id}.wav`;
    writeWav(join(paths.audioDir, `${s.id}.wav`), { samples, sampleRate: t.sampleRate, channels: 1 });
    out.scenes[s.id] = {
      file: rel,
      duration: round(joined.duration),
      lines: s.lines.map((l, i) => ({ text: l.text, speak: l.speak, hash: l.hash, start: round(spansById[s.id][i][0]), end: round(spansById[s.id][i][1]) })),
    };
    total += joined.duration;
  }
  if (Number.isFinite(measured)) out.loudness = { measured: round(measured), target, gainDb: round(target - measured) };
  out.totalNarration = round(total);
  if (acceptanceConfig(config) || verify || typeof transcribe === "function") {
    await verifyNarrationTake(project, script, out, { context, verify, transcribe, cachedOnly, prevTimings: readJson(paths.timings, null) });
  }
  return out;
}

const round = (x) => Math.round(x * 1000) / 1000;

function sceneLineSpans(scene, clip, sampleRate) {
  return alignLines(scene.lines.map((l) => Math.max(1, spokenLength(l.speak))), clip.length / sampleRate,
    findPauses(clip, sampleRate), scene.lines.map((l) => l.pause));
}

// Each scene's syllables per second as the rate gate counts them (caption text over the speech
// each line spans): line unit times each clip, scene unit places the lines on the scene's pauses.
function sceneRates(scenes, prepared, sampleRate) {
  const rates = [];
  for (const s of scenes) {
    if (!s.lines.length) continue;
    const { clips, spans } = prepared[s.id];
    const chars = s.lines.reduce((n, l) => n + spokenLength(l.text), 0);
    const speech = spans ? spans.reduce((n, [a, b]) => n + (b - a), 0) : clips.reduce((n, c) => n + c.length / sampleRate, 0);
    if (speech > 0) rates.push(chars / speech);
  }
  return rates;
}
