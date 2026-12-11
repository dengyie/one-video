import { UserError } from "../core/project.mjs";
import { viaApiBase } from "../core/http.mjs";
import { loadSchema, validate } from "../core/schema.mjs";
import { spokenLength } from "../core/text.mjs";
import { canonicalJson, sha256 } from "../core/upstream-state.mjs";
import { ask, llmConfig } from "../llm/client.mjs";
import { scriptPrompt, scriptQuestions, scriptSystemPrompt } from "../prompts/script.mjs";
import { bindSentences } from "./claims.mjs";

export { scriptFacts } from "./claims.mjs";

export const SCRIPT_PARAMETERS = { maxTokens: 6000, temperature: 0.2 };
const REQUEST_LIMITS = { timeoutSec: 60, maxResponseBytes: 256 * 1024, httpsOnly: true };

export function scriptProvider(config) {
  const { baseUrl, models, keyEnv } = llmConfig(config);
  let url;
  try { url = new URL(viaApiBase(baseUrl)); } catch { throw new UserError("invalid script LLM base URL"); }
  if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(url.href)) {
    throw new UserError("script LLM base URL must be HTTPS without credentials, query or fragment");
  }
  const model = models[0];
  if (!model?.trim()) throw new UserError("script requires a configured LLM model");
  return { provider: url.href.replace(/\/$/, ""), baseUrl, model, keyEnv };
}

function promptFor({ proposal, intent, facts, config }) {
  const context = {
    proposal, intent, targetSeconds: config.targetSeconds ?? null,
    syllablesPerSecond: config.tts?.syllablesPerSecond ?? 4.8,
    facts: [...facts.values()].map(({ factId, text, scope, basis, confidence, formula }) => ({
      factId, text, scope, basis, confidence, ...(formula && { formula }),
    })),
  };
  return scriptPrompt(context, loadSchema("script-draft"));
}

export function scriptRequestSha(context, { provider, model }) {
  return sha256(canonicalJson(model === null ? { provider, model } : {
    provider, model, parameters: SCRIPT_PARAMETERS, limits: REQUEST_LIMITS, system: scriptSystemPrompt, prompt: promptFor(context),
  }));
}

export async function askForScript(context, { baseUrl, model, keyEnv }, costs) {
  if (!costs) throw new UserError(`script LLM cost is unknown; set a project cost budget and cost.ratesUsd["llm/${model}"] before generating`);
  const prompt = promptFor(context);
  if (Buffer.byteLength(prompt) > 128 * 1024) throw new UserError("script prompt exceeds 128 KiB; narrow the reviewed production scope");
  const { text } = await ask({
    prompt, system: scriptSystemPrompt, maxTokens: SCRIPT_PARAMETERS.maxTokens,
    config: { llm: { baseUrl, models: [model], keyEnv } }, costs, requestLimits: REQUEST_LIMITS,
  });
  return text;
}

export function projectScript({ research, intent, facts, config }, bytes) {
  const reject = (reason) => ({ version: 1, outcome: { status: "rejected", reason } });
  let draft;
  try { draft = JSON.parse(bytes.toString()); } catch { return reject("invalid-script-draft-json"); }
  const [invalid] = validate(loadSchema("script-draft"), draft);
  if (invalid) return reject(`invalid script draft: ${invalid}`);
  const { scenes, lexicon = {} } = draft;
  if (new Set(scenes.map(({ id }) => id)).size !== scenes.length) return reject("duplicate scene ID");
  if (scenes[0].beat !== "hook" || scenes[0].question !== "opening" ||
      scenes.at(-1).beat !== "landing" || scenes.at(-1).question !== "limits" ||
      scenes.slice(1, -1).some(({ beat }) => ["hook", "landing"].includes(beat))) {
    return reject("script must open with the audience question and end with the limits of the evidence");
  }
  const first = scenes[0].sentences[0];
  const last = scenes.at(-1).sentences.at(-1);
  if (first.kind !== "transition" || first.phrase !== "opening" || last.kind !== "transition" || last.phrase !== "closing" ||
      !scenes.slice(1, -1).every(({ sentences }) => sentences.some(({ kind }) => kind === "fact" || kind === "inference"))) {
    return reject("script needs an opening question, evidence in each body scene and a closing return to the evidence");
  }
  let bindings;
  try { bindings = bindSentences(scenes, facts, intent.keyClaims); }
  catch (error) { if (!(error instanceof UserError)) throw error; return reject(error.message); }
  const spoken = bindings.flatMap(({ sentences }) => sentences.map(({ text }) => text)).join(" ");
  if (Object.entries(lexicon).some(([term, cue]) => cue !== [...term].join(" ") || !spoken.includes(term))) {
    return reject("lexicon must spell out abbreviations that actually occur in the narration");
  }
  const script = {
    title: research.topic,
    ...(Object.keys(lexicon).length && { lexicon }),
    scenes: scenes.map(({ id, beat, question, explicitLines }, i) => {
      const { sentences } = bindings[i];
      return {
        id, beat, question: scriptQuestions[question],
        ...(explicitLines ? { lines: sentences.map(({ text }) => ({ text, pause: "sentence" })) }
          : { narration: sentences.map(({ text }) => text).join("") }),
        claims: [...new Set(sentences.flatMap(({ factId }) => factId ? [factId] : []))],
      };
    }),
  };
  const warnings = [];
  const pacing = bindings.map(({ sceneId, sentences }, i) => {
    const syllables = sentences.reduce((sum, { text }) => sum + spokenLength(text), 0);
    const estimatedSeconds = Number((syllables / (config.tts?.syllablesPerSecond ?? 4.8) + sentences.length * 0.3 + 0.5).toFixed(2));
    const [min, max] = i === 0 ? [0, 12] : [8, 20];
    if (estimatedSeconds < min || estimatedSeconds > max) warnings.push({
      level: "warn", gate: "script-pacing", msg: `scene "${sceneId}": estimated ${estimatedSeconds}s (prefer ${min ? min + "–" : "≤"}${max}s)`,
    });
    return { sceneId, estimatedSeconds };
  });
  return { version: 1, outcome: { status: "awaiting-selection", reason: "human-script-review-required" }, script, bindings, pacing, warnings };
}
