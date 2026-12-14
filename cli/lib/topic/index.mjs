import { llmConfig, ask } from "../llm/client.mjs";
import { viaApiBase } from "../core/http.mjs";
import { UserError } from "../core/project.mjs";
import { validate } from "../core/schema.mjs";
import { canonicalJson, sha256 } from "../core/upstream-state.mjs";
import { topicPrompt, topicSystemPrompt } from "../prompts/index.mjs";
import { rankTopics } from "./rank.mjs";

const TOPIC_PARAMETERS = { maxTokens: 6000, temperature: 0.2 };
const REQUEST_LIMITS = { timeoutSec: 60, maxResponseBytes: 256 * 1024, httpsOnly: true };
const MAX_TIMEOUT_SEC = 180;
const MIN_MAX_TOKENS = 512;
const MAX_MAX_TOKENS = 24000;

export function topicParameters({ timeoutSec, maxTokens = TOPIC_PARAMETERS.maxTokens } = {}) {
  if (timeoutSec !== undefined && (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > MAX_TIMEOUT_SEC)) {
    throw new UserError(`llm.topicTimeoutSec must be an integer between 1 and ${MAX_TIMEOUT_SEC}`);
  }
  if (!Number.isInteger(maxTokens) || maxTokens < MIN_MAX_TOKENS || maxTokens > MAX_MAX_TOKENS) {
    throw new UserError(`llm.topicMaxTokens must be an integer between ${MIN_MAX_TOKENS} and ${MAX_MAX_TOKENS}`);
  }
  return { ...TOPIC_PARAMETERS, maxTokens, ...(timeoutSec !== undefined && { timeoutSec }) };
}

const topicLimits = ({ timeoutSec }) => ({ ...REQUEST_LIMITS, timeoutSec: timeoutSec ?? REQUEST_LIMITS.timeoutSec });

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
  const { baseUrl, models, keyEnv, topicTimeoutSec, topicMaxTokens } = llmConfig(config);
  let url;
  try { url = new URL(viaApiBase(baseUrl)); } catch { throw new UserError("invalid topic LLM base URL"); }
  if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(url.href)) {
    throw new UserError("topic LLM base URL must be HTTPS without credentials, query or fragment");
  }
  const model = models[0];
  if (!model?.trim()) throw new UserError("topic requires a configured LLM model");
  return { provider: url.href.replace(/\/$/, ""), baseUrl, model, keyEnv,
    parameters: topicParameters({ timeoutSec: topicTimeoutSec, maxTokens: topicMaxTokens }) };
}

export function topicRequestSha(brief, { provider, model }, parameters) {
  const { timeoutSec: _timeoutSec, ...generation } = parameters;
  return sha256(canonicalJson({
    provider, model, parameters: generation, limits: topicLimits(parameters),
    system: topicSystemPrompt, prompt: topicPrompt(canonicalJson(brief)),
  }));
}

export async function askForTopics(brief, { baseUrl, model, keyEnv, parameters }, costs) {
  if (!costs) throw new UserError(`topic LLM cost is unknown; set a project cost budget and cost.ratesUsd["llm/${model}"] before generating`);
  const { text } = await ask({
    prompt: topicPrompt(canonicalJson(brief)), system: topicSystemPrompt, maxTokens: parameters.maxTokens,
    config: { llm: { baseUrl, models: [model], keyEnv } }, costs, requestLimits: topicLimits(parameters),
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
