import { UserError } from "../core/project.mjs";
import { extractNumbers, zhFactText } from "../core/text.mjs";
import { canonicalJson } from "../core/upstream-state.mjs";
import { scriptOpinions, scriptTransitions } from "../prompts/script.mjs";

const indexById = (items) => {
  const entries = new Map(items.map((item) => [item.id, item]));
  if (entries.size !== items.length) throw new UserError("script requires unique U2 fact and source IDs");
  return entries;
};

export function scriptFacts(research, evidence, intent) {
  const entries = indexById(evidence.facts);
  const sources = indexById(evidence.sources);
  const facts = indexById(research.facts);
  if (research.asOf !== evidence.asOf || entries.size < facts.size ||
      [...entries.values()].filter(({ status }) => status === "verified").length !== facts.size) {
    throw new UserError("script requires matching reviewed research and U2 evidence");
  }
  const bound = new Map();
  for (const fact of facts.values()) {
    const entry = entries.get(fact.id);
    const primary = sources.get(entry?.primary);
    const check = entry?.checks.find(({ source, status, relation }) =>
      source === entry.primary && status === "valid" && relation === "support");
    const basis = entry?.formula?.basis ?? check?.basis;
    const inputs = entry?.formula?.inputs.map((id) => bound.get(id));
    const observedOn = check?.observedOn ?? inputs?.[1]?.observedOn;
    if (entry?.status !== "verified" || primary?.status !== "available" || !primary.license.excerpt ||
      fact.confidence !== entry.confidence || fact.value !== entry.normalized || fact.unit !== basis?.unit ||
      fact.source.url !== primary.finalUrl || fact.source.title !== primary.title || fact.source.publisher !== primary.publisher ||
      (check && (fact.quote !== check.quote || fact.source.locator !== check.locator.label)) ||
      (!entry.formula && !check) || inputs?.some((input) => !input) || !fact.scope || !observedOn) {
      throw new UserError(`script fact "${fact.id}" does not match verified U2 evidence`);
    }
    const { entity, region, period, metric } = entry.scope;
    const context = `${entity}（${region}，${period}）的`;
    const unit = basis.unit === "pp" ? "个百分点" : basis.unit;
    const { value, confidence } = fact;
    const statement = entry.formula
      ? `${context}${metric}约为${value}${unit}（按${inputs[0].scope.period}至${inputs[1].scope.period}同口径值推算）。`
      : `${context}${typeof value === "string" ? `${metric}：${value}` : `${metric}为${confidence === "estimate" ? "约" : ""}${value}${basis.unit}`}（${observedOn}）。`;
    const scope = `${entity}；${region}；${period}；分母：${basis.denominator}；基期：${basis.basePeriod}；数据日期：${observedOn}`;
    if (fact.claim !== statement || fact.scope !== scope) {
      throw new UserError(`script fact "${fact.id}" changes the U2 claim or its measurement scope`);
    }
    const publisher = extractNumbers(primary.publisher).length ? "媒体" : primary.publisher;
    const attribution = confidence === "reported" ? `据${publisher}报道，`
      : confidence === "estimate" && typeof value === "string" ? "现有材料只能提供一个估计：" : "";
    const denominator = basis.denominator === "不适用" ? "" : `统计口径是${basis.denominator}。`;
    const support = inputs
      ? [...new Map(inputs.flatMap((input) => input.sources.map((source) => {
        const origin = { ...source, factId: source.factId ?? input.factId };
        return [`${origin.factId}/${source.id}`, origin];
      }))).values()]
      : entry.checks.filter(({ status, relation }) => status === "valid" && relation === "support")
        .map(({ source, locator, quote, raw }) => ({
          id: source, url: sources.get(source)?.finalUrl, title: sources.get(source)?.title,
          publisher: sources.get(source)?.publisher, locator, quote, raw,
        }));
    if (!support.length || support.some(({ url, title, publisher }) => !url || !title || !publisher)) {
      throw new UserError(`script fact "${fact.id}" is missing supporting sources`);
    }
    bound.set(fact.id, {
      factId: fact.id, claim: fact.claim,
      text: denominator + attribution + zhFactText(typeof value === "string"
        ? statement.replace(`（${observedOn}）。`, "。") : statement),
      value, unit: basis.unit,
      scope: entry.scope, basis, observedOn, confidence, sources: support,
      ...(entry.formula && { formula: entry.formula }),
    });
  }
  if (intent.keyClaims.some((id) => !bound.has(id)) || new Set(intent.keyClaims).size !== intent.keyClaims.length) {
    throw new UserError("script requires every key claim to link to one verified fact");
  }
  return bound;
}

export function bindSentences(scenes, facts, keyClaims) {
  const used = new Set();
  const bindings = scenes.map(({ id, beat, sentences }) => ({
    sceneId: id,
    sentences: sentences.map(({ kind, factId, phrase }, index) => {
      if (kind === "transition" || kind === "opinion") {
        return { index, kind, text: (kind === "transition" ? scriptTransitions : scriptOpinions)[phrase] };
      }
      const fact = facts.get(factId);
      if (!fact) throw new UserError(`scene "${id}" links an unknown or unverified fact "${factId}"`);
      if (Boolean(fact.formula) !== (kind === "inference")) throw new UserError(`scene "${id}" misclassifies "${factId}" as ${kind}`);
      if (beat === "landing" && !used.has(factId)) throw new UserError(`landing introduces new fact "${factId}"`);
      if (fact.formula?.inputs.some((input) => !used.has(input))) {
        throw new UserError(`scene "${id}" needs the reviewed inputs before the inference "${factId}"`);
      }
      used.add(factId);
      return { index, kind, ...fact };
    }),
  }));
  const missing = keyClaims.filter((id) => !used.has(id));
  if (missing.length) throw new UserError(`script omits key claims: ${missing.join(", ")}`);
  return bindings;
}
