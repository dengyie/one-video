// Pluggable speech-to-text transcription for delivered narration WAVs.
// Supports WAV-bound sidecars, settings-specific cached transcripts, local Whisper CLI (free),
// and OpenAI-compatible /audio/transcriptions endpoints (respecting free-only policies).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { projectCosts } from "../core/costs.mjs";
import { resolveApiKey, trustedKeyHost, viaApiBase } from "../core/http.mjs";
import { readJson, UserError, writeJson } from "../core/project.mjs";

const exec = promisify(execFile);
const quote = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const CURL_NETWORK_ERRORS = new Set([5, 6, 7, 16, 18, 28, 35, 52, 55, 56, 92, 95, 96, 97]);
const CURL_BEFORE_SEND_ERRORS = new Set([5, 6, 7, 35, 60]);

function normalizeTranscript(raw, provider, wordTiming = false) {
  if (!raw || typeof raw !== "object") return null;
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  const segments = Array.isArray(raw.segments)
    ? raw.segments.map((seg) => ({
      text: String(seg.text ?? "").trim(),
      start: Number(seg.start),
      end: Number(seg.end),
      ...(Number.isFinite(seg.confidence) && { confidence: seg.confidence }),
      ...(Number.isFinite(seg.avg_logprob) && !Number.isFinite(seg.confidence) && {
        confidence: Math.max(0, Math.min(1, Math.exp(seg.avg_logprob))),
      }),
    })).filter((s) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
    : [];
  const rawWords = Array.isArray(raw.words) && raw.words.length
    ? raw.words
    : Array.isArray(raw.segments)
      ? raw.segments.flatMap((seg) => Array.isArray(seg.words) ? seg.words : [])
      : [];
  const words = rawWords.map((w) => {
    const start = wordTiming ? w?.start : Number(w.start);
    const end = wordTiming ? w?.end : Number(w.end);
    const midpoint = (start + end) / 2;
    const confidence = Number.isFinite(w?.confidence) ? w.confidence : Number.isFinite(w?.probability) ? w.probability
      : wordTiming ? segments.find((s) => s.start <= midpoint && midpoint < s.end)?.confidence : undefined;
    return { text: String(w?.word ?? w?.text ?? "").trim(), start, end, ...(confidence !== undefined && { confidence }) };
  }).filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));

  let confidence = Number.isFinite(raw.confidence) ? raw.confidence : null;
  if (!wordTiming && confidence === null && words.some((w) => Number.isFinite(w.confidence))) {
    const scored = words.filter((w) => Number.isFinite(w.confidence));
    confidence = scored.reduce((sum, w) => sum + w.confidence, 0) / scored.length;
  } else if (!wordTiming && confidence === null && segments.some((s) => Number.isFinite(s.confidence))) {
    const scored = segments.filter((s) => Number.isFinite(s.confidence));
    confidence = scored.reduce((sum, s) => sum + s.confidence, 0) / scored.length;
  }

  return {
    text,
    provider: wordTiming ? provider : raw.provider ?? provider,
    ...(wordTiming && { wordTimingSource: "measured-asr" }),
    ...(confidence !== null && { confidence: Math.round(confidence * 1000) / 1000 }),
    ...(words.length && { words }),
    ...(segments.length && { segments }),
  };
}

const whisperCommand = () => process.env.ONEVIDEO_WHISPER_CMD || "whisper";
const settingsHash = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function transcriptionSettingsKey({ provider = "auto", model = "whisper-1", language = "zh", baseUrl, keyEnv, wordTiming } = {}) {
  const contract = wordTiming ? ["measured-word-timing-v1"] : [];
  if (provider === "transcript") return settingsHash([provider, ...contract]);
  const local = provider === "auto" || provider === "whisper-local";
  const remote = provider === "auto" || provider === "openai-api";
  return settingsHash([provider, model, language,
    local ? whisperCommand() : null,
    remote ? viaApiBase(baseUrl)?.replace(/\/$/, "") : null,
    remote ? keyEnv : null, ...contract]);
}

function readSidecar(wavPath, { sceneId, wavSha256, projectRoot, wordTiming }) {
  if (wordTiming && !wavSha256) return null;
  const candidates = [
    `${wavPath}.transcript.json`,
    ...(projectRoot && sceneId ? [join(projectRoot, "plan", "transcripts", `${sceneId}.json`)] : []),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const data = readJson(file, null);
    if (!data) continue;
    // Require exact WAV SHA-256 binding when known so a replaced WAV cannot be certified by an old sidecar.
    if (wavSha256 && data.wavSha256 !== wavSha256) continue;
    const measured = wordTiming && data.wordTimingSource === "measured-asr";
    const norm = normalizeTranscript(data, data.provider ?? "transcript", measured);
    if (norm?.text) return norm;
  }
  return null;
}

async function runWhisperLocal(wavPath, { language = "zh", model, wordTiming }) {
  const cmd = whisperCommand();
  const dir = mkdtempSync(join(tmpdir(), "ov-whisper-"));
  try {
    const args = [wavPath, "--output_dir", dir, "--output_format", "json", "--word_timestamps", "True"];
    if (language) args.push("--language", language);
    if (model && model !== "whisper-1") args.push("--model", model);
    await exec(cmd, args, { maxBuffer: 16 * 1024 * 1024, timeout: 180_000 });
    const stem = basename(wavPath).replace(/\.[^.]+$/, "");
    const outFile = join(dir, `${stem}.json`);
    if (!existsSync(outFile)) return { text: "", reason: `${cmd} produced no JSON output` };
    return normalizeTranscript(JSON.parse(readFileSync(outFile, "utf8")), "whisper-local", wordTiming);
  } catch (error) {
    if (error.code === "ENOENT") {
      return { text: "", unavailable: true, reason: `local whisper binary "${cmd}" not found on PATH` };
    }
    const detail = String(error.stderr ?? error.message ?? "").trim().split("\n").at(-1);
    return { text: "", reason: `local whisper failed${detail ? `: ${detail}` : ""}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runOpenAiApi(wavPath, { baseUrl, keyEnv, model = "whisper-1", language = "zh", context, project, wordTiming }) {
  if (context?.spendPolicy === "free-only") {
    return { text: "", unavailable: true, reason: "paid narration transcription is blocked by free-only mode" };
  }
  if (!trustedKeyHost(baseUrl)) {
    return {
      text: "",
      unavailable: true,
      reason: `refusing to send transcription credentials to untrusted host (${baseUrl}); add its hostname to ONEVIDEO_KEY_HOSTS`,
    };
  }
  const keyInfo = resolveApiKey(keyEnv, baseUrl);
  if (!keyInfo) {
    return { text: "", unavailable: true, reason: `no API key for transcription (${keyEnv ?? "MANGO_API_KEY"})` };
  }
  const url = `${viaApiBase(baseUrl).replace(/\/$/, "")}/audio/transcriptions`;
  const lines = [
    `url = ${quote(url)}`,
    `header = ${quote(`Authorization: Bearer ${keyInfo.key}`)}`,
    `form = ${quote(`file=@${wavPath};type=audio/wav`)}`,
    `form = ${quote(`model=${model}`)}`,
    `form = ${quote("response_format=verbose_json")}`,
    `form = ${quote("timestamp_granularities[]=word")}`,
    `form = ${quote("timestamp_granularities[]=segment")}`,
  ];
  if (language) lines.push(`form = ${quote(`language=${language}`)}`);
  const config = lines.join("\n") + "\n";

  const costs = project ? projectCosts(project) : null;
  let reservation;
  if (costs) {
    try {
      reservation = await costs.reserve(`transcription/${model}`);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return { text: "", unavailable: true, reason: error.message };
    }
  }

  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const writeOut = "\n%{http_code} %{size_request} %{size_upload} %{time_pretransfer}";
      const args = [...(costs || wordTiming ? ["-q"] : []), "-sS", "-K", "-", "-w", writeOut, "-m", "180"];
      const child = execFile("curl", args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        const nl = stdout.lastIndexOf(10);
        const transfer = /^(\d{3}) (\d+) (\d+) (\d+(?:\.\d+)?)$/.exec(stdout.subarray(nl + 1).toString());
        const notTransferred = transfer?.[1] === "000" &&
          (Number(transfer[4]) === 0 || (transfer[2] === "0" && transfer[3] === "0"));
        if (err) return reject(Object.assign(new Error(`transcription curl failed: ${stderr?.toString().trim() || err.message}`), {
          code: err.code,
          notSent: notTransferred || err.syscall === "spawn curl" ||
            (!transfer && err.code === 3) || CURL_BEFORE_SEND_ERRORS.has(err.code),
        }));
        resolve({ status: Number(transfer?.[1] ?? 0), body: stdout.subarray(0, nl) });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(config);
    });
  } catch (error) {
    if (costs) await costs.reconcile(reservation, { failed: true, notSent: error.notSent === true });
    if (CURL_NETWORK_ERRORS.has(error.code)) {
      return { text: "", unavailable: true, remoteFailed: true, reason: error.message };
    }
    throw error;
  }

  const { status, body } = response;
  if (costs) await costs.reconcile(reservation, { failed: !(status >= 200 && status < 300) });
  if (status < 200 || status >= 300) {
    return { text: "", reason: `transcription API returned HTTP ${status}: ${body.subarray(0, 200).toString()}` };
  }
  try {
    return normalizeTranscript(JSON.parse(body.toString()), "openai-api", wordTiming);
  } catch {
    return { text: "", reason: "transcription API returned non-JSON response" };
  }
}

export async function transcribeAudio(wavPath, options = {}) {
  const { provider = "auto", cacheDir, wavSha256, context, cachedOnly, remoteFailure, wordTiming, refresh } = options;
  const settingsKey = transcriptionSettingsKey(options);
  const cacheFile = cacheDir && wavSha256 && provider !== "transcript"
    ? join(cacheDir, `transcript-${settingsHash([wavSha256, settingsKey])}.json`)
    : null;
  const cached = !refresh && cacheFile && readJson(cacheFile, null);
  if (cached && cached.wavSha256 === wavSha256 && cached.settingsKey === settingsKey &&
      typeof cached.text === "string" && cached.text.trim()) {
    return normalizeTranscript(cached, cached.provider, wordTiming && cached.wordTimingSource === "measured-asr");
  }
  const sidecar = !wordTiming || provider === "transcript" ? readSidecar(wavPath, options) : null;
  if (sidecar) return sidecar;
  if (provider === "transcript" || cachedOnly) {
    return { text: "", reason: `no transcript sidecar found for ${basename(wavPath)}` };
  }

  const store = (result) => {
    if (cacheFile && result?.text && (!wordTiming || result.words?.length)) writeJson(cacheFile, { wavSha256, settingsKey, ...result });
    return result;
  };
  const remote = async () => remoteFailure
    ? { text: "", unavailable: true, reason: `skipping remote transcription after relay failure: ${remoteFailure}` }
    : store(await runOpenAiApi(wavPath, options));
  if (provider === "whisper-local") {
    return store(await runWhisperLocal(wavPath, options));
  }

  if (provider === "openai-api") {
    return remote();
  }

  // "auto": try free local whisper first, then OpenAI-compatible API if allowed & key available.
  const local = await runWhisperLocal(wavPath, options);
  if (local?.text) return store(local);
  if (context?.spendPolicy !== "free-only" && trustedKeyHost(options.baseUrl) && resolveApiKey(options.keyEnv, options.baseUrl)) {
    return remote();
  }
  return {
    text: "",
    reason: local?.reason ?? "no transcription backend available (install local whisper or configure tts.acceptance.provider)",
  };
}
