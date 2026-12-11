import { UserError } from "../core/project.mjs";
import { validateNamed } from "../core/schema.mjs";
import { canonicalJson } from "../core/upstream-state.mjs";
import { researchReview } from "../prompts/research.mjs";
import { draftProposal } from "./proposal.mjs";
import { collectSources, sourceUrl, SOURCE_LIMITS } from "./sources.mjs";
import { verifyResearch } from "./verify.mjs";

export { collectSources, draftProposal, SOURCE_LIMITS };

const validDate = (value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const unique = (values) => new Set(values).size === values.length;
const scopeKey = ({ metric, entity, region, period }) =>
  canonicalJson([metric, entity, region, period].map((value) => value.trim().normalize("NFKC")));
const numeric = /^-?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?$/;

export function researchWorksheet(bytes) {
  if (!bytes || bytes.length > 128 * 1024) throw new UserError("research worksheet is missing or exceeds 128 KiB");
  let worksheet;
  try { worksheet = JSON.parse(bytes); } catch { throw new UserError("invalid JSON in research worksheet"); }
  const errors = validateNamed("research-sources", worksheet);
  if (errors.length) throw new UserError(`invalid research worksheet: ${errors[0]}`);
  const { sources, facts, asOf } = worksheet;
  const byId = new Map(sources.map((source) => [source.id, source]));
  if (!validDate(asOf) || byId.size !== sources.length || !unique(facts.map(({ id }) => id))) {
    throw new UserError("invalid cutoff date or duplicate ID");
  }
  for (const { url, publishedOn, origin, kind, snapshot, access, id } of sources) {
    sourceUrl(url);
    if ((publishedOn !== "unknown" && !validDate(publishedOn)) || (snapshot && access) ||
        (kind === "reprint" && !origin) || (kind !== "reprint" && origin)) throw new UserError(`invalid source metadata: ${id}`);
    const chain = new Set([id]);
    for (let parent = origin; parent !== null; parent = byId.get(parent).origin) {
      if (!byId.has(parent) || chain.has(parent)) throw new UserError(`invalid origin chain: ${id}`);
      chain.add(parent);
    }
  }
  const factDays = new Map();
  const occupied = new Set();
  for (const { id, scope, observations, formula } of facts) {
    if (observations?.some(({ source, observedOn, valueKind, basis, raw }) => !byId.has(source) || !validDate(observedOn) ||
        (valueKind === "text" ? basis.unit !== "不适用" : (raw.length > 24 || !numeric.test(raw)))) ||
        formula?.inputs.some((input) => !factDays.has(input))) throw new UserError(`invalid fact input: ${id}`);
    const days = observations ? new Set(observations.map(({ observedOn }) => observedOn)) : factDays.get(formula.inputs[1]);
    for (const day of days) {
      const key = canonicalJson([scopeKey(scope), day]);
      if (occupied.has(key)) throw new UserError("duplicate fact scope and observation date");
      occupied.add(key);
    }
    factDays.set(id, days);
  }
  return worksheet;
}

export function projectResearch(topic, worksheet, snapshots) {
  const { evidence, research, reason } = verifyResearch(topic, worksheet, snapshots);
  const incomplete = evidence.sources.some(({ status, license }) => status !== "available" || !license.snapshot);
  const stop = reason ?? (incomplete ? "licensed-snapshots-required" : null);
  return {
    evidence, research, incomplete, review: researchReview,
    outcome: stop ? { status: "blocked", reason: stop } : { status: "awaiting-selection", reason: "human-selection-required" },
  };
}
