import { viaApiBase } from "../core/http.mjs";
import { UserError } from "../core/project.mjs";
import { loadSchema, validate } from "../core/schema.mjs";
import { copiesInTenThousands, normalizeForMatch } from "../core/text.mjs";
import { canonicalJson, sha256 } from "../core/upstream-state.mjs";
import { ask, llmConfig } from "../llm/client.mjs";
import { shotPrompt, shotSystemPrompt } from "../prompts/shotplan.mjs";

export const SHOT_PARAMETERS = { maxTokens: 6000, temperature: 0.2 };
const REQUEST_LIMITS = { timeoutSec: 60, maxResponseBytes: 256 * 1024, httpsOnly: true, retries: 0 };

export function shotProvider(config) {
  const { baseUrl, models, keyEnv } = llmConfig(config);
  let url;
  try { url = new URL(viaApiBase(baseUrl)); } catch { throw new UserError("invalid shots LLM base URL"); }
  if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(url.href)) {
    throw new UserError("shots LLM base URL must be HTTPS without credentials, query or fragment");
  }
  if (!models[0]?.trim()) throw new UserError("shots requires a configured LLM model");
  return { provider: url.href.replace(/\/$/, ""), baseUrl, model: models[0], keyEnv };
}

const promptFor = ({ script, intent, research }) => shotPrompt({
  script, intent, facts: research.facts.filter(({ id }) => intent.keyClaims.includes(id))
    .map(({ id, claim, scope, unit, value }) => ({ id, claim, scope, ...(unit === undefined ? {} : { unit }), ...(value === undefined ? {} : { value }) })),
}, loadSchema("shot-plan"));

export function shotRequestSha(context, { provider, model }, inputs, stage) {
  return sha256(canonicalJson({
    stage, inputs, provider, model,
    ...(model !== null && { system: shotSystemPrompt, prompt: promptFor(context), parameters: SHOT_PARAMETERS, limits: REQUEST_LIMITS }),
  }));
}

export async function askForShots(context, { baseUrl, model, keyEnv }, costs) {
  if (!costs) throw new UserError(`shots LLM cost is unknown; set a project cost budget and cost.ratesUsd["llm/${model}"]`);
  const prompt = promptFor(context);
  if (Buffer.byteLength(prompt) > 128 * 1024) throw new UserError("shots prompt exceeds 128 KiB; narrow the reviewed production scope");
  const { text } = await ask({
    prompt, system: shotSystemPrompt, maxTokens: SHOT_PARAMETERS.maxTokens,
    config: { llm: { baseUrl, models: [model], keyEnv } }, costs, requestLimits: REQUEST_LIMITS,
  });
  return text;
}

export function parseCandidate(schema, bytes) {
  let draft;
  try { draft = JSON.parse(bytes.toString()); } catch { throw new UserError(`invalid ${schema} JSON`); }
  const [invalid] = validate(loadSchema(schema), draft);
  if (invalid) throw new UserError(`invalid ${schema}: ${invalid}`);
  return draft;
}

export function statCardValue(fact) {
  const raw = String(fact.value);
  const decimals = raw.split(".")[1]?.length ?? 0;
  const value = Number(raw);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(raw) ||
      !Number.isSafeInteger(Math.round(value * 10 ** decimals)) ||
      !fact.unit?.trim() || value.toFixed(decimals) !== raw) {
    throw new UserError(`fact "${fact.id}" cannot be displayed as an exact stat card; use a reviewed statement`);
  }
  const copies = copiesInTenThousands(value, fact.unit);
  if (copies !== null) return { value: copies, format: { compact: "none", decimals: 0, suffix: "万份" } };
  return { value, format: { compact: "none", decimals, suffix: fact.unit } };
}

export function validateShotPlan({ script, intent, research }, bytes) {
  const plan = parseCandidate("shot-plan", bytes);
  if (plan.scenes.length !== script.scenes.length || script.scenes.some(({ id }, i) => id !== plan.scenes[i].id) ||
      new Set(plan.scenes.map(({ id }) => id)).size !== plan.scenes.length) {
    throw new UserError("shot plan scenes must match the script one-for-one in script order");
  }
  const facts = new Map(research.facts.map((fact) => [fact.id, fact]));
  for (const [i, scene] of plan.scenes.entries()) {
    const written = script.scenes[i];
    const narration = normalizeForMatch(written.lines?.map((line) => typeof line === "string" ? line : line.text).join("") ?? written.narration ?? "");
    const expected = new Set((written.claims ?? []).filter((id) => intent.keyClaims.includes(id)));
    const bound = new Set(), ids = new Set();
    let lastCue = -1;
    for (const shot of scene.shots) {
      const fail = (reason) => { throw new UserError(`scene "${scene.id}" shot "${shot.id}": ${reason}`); };
      if (ids.has(shot.id)) fail("duplicate shot ID");
      ids.add(shot.id);
      const cue = normalizeForMatch(shot.cue), position = narration.indexOf(cue);
      if (!cue || position < 0) fail("cue phrase not found in scene narration");
      if (position <= lastCue || narration.indexOf(cue, position + 1) >= 0) fail("cue must be unique and in narration order");
      lastCue = position;
      const factsScene = ["stat-cards", "bullets"].includes(scene.sceneType);
      if (factsScene !== (shot.evidence.length > 0) || shot.illustration === factsScene) fail("evidence and non-factual illustration must be distinct");
      if ((scene.sceneType === "media") !== Boolean(shot.assetNeed)) fail("asset needs are only supported and required for media shots");
      if (scene.sceneType !== "media" && shot.framing !== "wide") fail("detail framing is not projectable for a laid-out scene");
      for (const { factId, display } of shot.evidence) {
        if (!expected.has(factId) || !facts.has(factId)) fail(`evidence "${factId}" must be a reviewed key claim linked by this scene`);
        if (bound.has(factId)) fail(`duplicate evidence "${factId}"`);
        if (display !== (scene.sceneType === "stat-cards" ? "value" : "statement")) fail("evidence display does not match the scene type");
        if (display === "value") statCardValue(facts.get(factId));
        bound.add(factId);
      }
    }
    for (const id of expected) if (!bound.has(id)) throw new UserError(`scene "${scene.id}" is missing shot evidence "${id}"`);
  }
  return plan;
}
