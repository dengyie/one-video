import { llmConfig, ask } from "../llm/client.mjs";
import { viaApiBase } from "../core/http.mjs";
import { UserError } from "../core/project.mjs";
import { validate } from "../core/schema.mjs";
import { canonicalJson, sha256 } from "../core/upstream-state.mjs";
import { topicPrompt, topicSystemPrompt } from "../prompts/index.mjs";
import { rankTopics } from "./rank.mjs";

export const TOPIC_PARAMETERS = { maxTokens: 6000, temperature: 0.2 };
const REQUEST_LIMITS = { timeoutSec: 60, maxResponseBytes: 256 * 1024, httpsOnly: true };

const validDate = (date) => {
  const value = Date.parse(date);
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === date;
};

export function readTopicBrief(schema, bytes) {
  if (!bytes || bytes.length > 128 * 1024) throw new UserError("topic brief is missing or exceeds 128 KiB");
  let brief;
  try { brief = JSON.parse(bytes.toString()); } catch { throw new UserError("invalid JSON in topic brief"); }
  const errors = validate(schema.$defs.brief, brief, schema);
  if (errors.length) throw new UserError(`invalid topic brief: ${errors[0]}`);
  const { start, end } = brief.timeWindow;
  if (!validDate(start) || !validDate(end) || end < start) throw new UserError("invalid topic brief timeWindow");
  return brief;
}

export function topicProvider(config) {
  const { baseUrl, models, keyEnv } = llmConfig(config);
  let url;
  try { url = new URL(viaApiBase(baseUrl)); } catch { throw new UserError("invalid topic LLM base URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new UserError("topic LLM base URL must be HTTPS without credentials, query or fragment");
  }
  const model = models[0];
  if (!model?.trim()) throw new UserError("topic requires a configured LLM model");
  return { provider: url.href.replace(/\/$/, ""), baseUrl, model, keyEnv };
}

export function topicRequestSha(brief, { provider, model }) {
  return sha256(canonicalJson({
    provider, model, parameters: TOPIC_PARAMETERS, limits: REQUEST_LIMITS,
    system: topicSystemPrompt, prompt: topicPrompt(canonicalJson(brief)),
  }));
}

export async function askForTopics(brief, { baseUrl, model, keyEnv }, costs) {
  if (!costs) throw new UserError(`topic LLM cost is unknown; set a project cost budget and cost.ratesUsd["llm/${model}"] before generating`);
  const { text } = await ask({
    prompt: topicPrompt(canonicalJson(brief)), system: topicSystemPrompt, maxTokens: TOPIC_PARAMETERS.maxTokens,
    config: { llm: { baseUrl, models: [model], keyEnv } }, costs, requestLimits: REQUEST_LIMITS,
  });
  return text;
}

export function projectTopics(schema, brief, bytes) {
  const rejected = (reason) => ({ version: 1, outcome: { status: "rejected", reason }, candidates: [] });
  let response;
  try { response = JSON.parse(bytes.toString()); } catch { return rejected("invalid-model-json"); }
  if (validate(schema.$defs.response, response, schema).length ||
    response.candidates.some(({ referenceDate }) => referenceDate !== null && !validDate(referenceDate))) {
    return rejected("invalid-model-response");
  }
  if (!response.candidates.length) return rejected("empty-candidates");
  const candidates = rankTopics(response.candidates, brief);
  const outcome = candidates.some(({ status }) => status === "eligible")
    ? { status: "awaiting-selection", reason: "human-selection-required" }
    : { status: "rejected", reason: "no-eligible-candidates" };
  return { version: 1, outcome, candidates };
}
