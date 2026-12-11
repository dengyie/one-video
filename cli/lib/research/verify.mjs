import { canonicalJson, sha256 } from "../core/upstream-state.mjs";
import { sourceText, sourceUrl } from "./sources.mjs";

const strength = { primary: 0, official: 0, reporting: 1, secondary: 2, reprint: 3 };
const scopeText = ({ entity, region, period }, { denominator, basePeriod }, day) =>
  `${entity}；${region}；${period}；分母：${denominator}；基期：${basePeriod}；数据日期：${day}`;
function quotedNumber(excerpt, raw, unit) {
  if (!excerpt) return false;
  for (const match of excerpt.matchAll(/(?<![\d.,−－-])[−－-]?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+−－-]?\d+)?(?![\d.,])/gu)) {
    const token = match[0];
    if (token.replace(/^[−－]/u, "-") !== raw) continue;
    if (raw.startsWith("-") && match.index > 0 && !/\s/u.test(excerpt[match.index - 1])) {
      const before = excerpt.slice(0, match.index);
      const preceding = before.endsWith(unit) ? before.slice(0, -unit.length).trimEnd() : before;
      if (/\d$/u.test(preceding)) continue;
    }
    const suffix = excerpt.slice(match.index + token.length).trimStart();
    if (!suffix.startsWith(unit)) continue;
    const afterUnit = suffix.slice(unit.length);
    if (/^\s*[\/／⁄∕]/u.test(afterUnit) && !/^\s+[\/／⁄∕]\s+[+−－-]?\d/u.test(afterUnit)) continue;
    if (!afterUnit || /^(?:\p{Script=Han}|[^\p{L}\p{N}])/u.test(afterUnit)) return true;
  }
  return false;
}
function decimalKey(raw) {
  const [whole, decimal = ""] = raw.replaceAll(",", "").split(".");
  const digits = whole.replace(/^(-?)0+(?=\d)/, "$1");
  const fraction = decimal.replace(/0+$/, "");
  return fraction ? `${digits}.${fraction}` : digits === "-0" ? "0" : digits;
}

function materialize(sources, snapshots) {
  const records = new Map();
  for (const { snapshot, access, ...source } of sources) {
    const canonicalUrl = sourceUrl(source.url).href;
    const capture = snapshots.find(({ id }) => id === source.id);
    const finalUrl = capture ? sourceUrl(capture.finalUrl).href : canonicalUrl;
    if (capture && (new URL(finalUrl).hostname !== new URL(canonicalUrl).hostname ||
      (canonicalUrl.startsWith("https:") && !finalUrl.startsWith("https:")))) throw new Error("invalid frozen source redirect");
    const bytes = capture && source.license.excerpt ? Buffer.from(capture.body, "base64") : null;
    records.set(source.id, {
      text: bytes ? sourceText(bytes) : null,
      meta: {
        ...source, canonicalUrl, finalUrl, retrievedAt: bytes ? capture.retrievedAt : null,
        contentSha256: bytes ? sha256(bytes) : null,
        status: !source.license.excerpt ? "unlicensed" : bytes ? "available" : "unavailable",
      },
    });
  }
  const parents = new Map(sources.map(({ id }) => [id, id]));
  const root = (id) => parents.get(id) === id ? id : root(parents.get(id));
  const seen = new Map();
  for (const { meta } of records.values()) {
    if (meta.origin) parents.set(root(meta.id), root(meta.origin));
    const keys = [meta.canonicalUrl, meta.finalUrl, meta.contentSha256].filter(Boolean);
    for (const key of keys) {
      if (seen.has(key)) parents.set(root(meta.id), root(seen.get(key)));
      else seen.set(key, meta.id);
    }
  }
  for (const { meta } of records.values()) meta.originId = root(meta.id);
  return records;
}

function checkObservation(observation, record, asOf) {
  const { locator: { start, end, label }, raw, observedOn, valueKind } = observation;
  const { meta, text } = record;
  const quote = text?.slice(start, end);
  const excerpt = quote?.replace(label, "");
  const normalized = valueKind === "text" ? raw.normalize("NFC").trim() : Number(raw.replaceAll(",", ""));
  const bounded = text && end <= text.length && end > start && end - start <= 320 &&
    (start === 0 || text[start - 1] === "\n") && (end === text.length || text[end] === "\n" || text.slice(end, end + 2) === "\r\n");
  const quotedValue = valueKind === "text" ? excerpt?.includes(raw) :
    quotedNumber(excerpt, raw, observation.basis.unit) && Math.abs(normalized) <= Number.MAX_SAFE_INTEGER;
  const valid = bounded && quote.includes(label) && quotedValue &&
    observedOn <= asOf && (meta.publishedOn === "unknown" || (observedOn <= meta.publishedOn && meta.publishedOn <= asOf));
  return {
    ...observation, originId: meta.originId, status: valid ? "valid" : "invalid",
    ...(valid && { quote, normalized }),
  };
}

const sourceProjection = (meta, locator) => ({
  title: meta.title, url: meta.finalUrl, publisher: meta.publisher, locator,
  ...(meta.publishedOn !== "unknown" && { date: meta.publishedOn }),
});

function observed(fact, records, asOf) {
  const { scope } = fact;
  const checks = fact.observations.map((obs) => checkObservation(obs, records.get(obs.source), asOf));
  const unresolved = (reason) => ({ checks, reason });
  if (checks.some(({ status }) => status === "invalid")) return unresolved("原文、位置、原值或截止日期未核实");
  if (new Set(checks.map(({ basis }) => canonicalJson(basis))).size !== 1) return unresolved("单位、分母或基期不一致，不能比较");
  if (new Set(checks.map(({ observedOn }) => observedOn)).size !== 1) return unresolved("数据日期不同，需分时点核查");
  const values = checks.map(({ valueKind, normalized, raw }) => valueKind === "text"
    ? ["text", normalized] : ["number", decimalKey(raw)]);
  if (checks.some(({ relation }) => relation === "counter") || new Set(values.map(canonicalJson)).size !== 1) {
    return unresolved("同口径下存在反证或数值冲突");
  }
  const ordered = [...checks].sort((a, b) =>
    strength[records.get(a.source).meta.kind] - strength[records.get(b.source).meta.kind]);
  const independent = new Set();
  for (const check of ordered) {
    if (independent.has(check.originId)) check.status = "duplicate";
    independent.add(check.originId);
  }
  const primary = ordered.find(({ source }) => records.get(source).meta.kind !== "reprint");
  if (!primary) return unresolved("只有转载，缺少原出处");
  const { basis, normalized, quote, observedOn } = primary;
  const meta = records.get(primary.source).meta;
  const confidence = strength[meta.kind] === 0 && meta.publishedOn !== "unknown" ? "confirmed"
    : meta.kind === "reporting" ? "reported" : "estimate";
  const scopeLine = scopeText(scope, basis, observedOn);
  const statement = typeof normalized === "string" ? `的${scope.metric}：${normalized}`
    : `的${scope.metric}为${confidence === "estimate" ? "约" : ""}${normalized}${basis.unit}`;
  return {
    checks, primary: meta.id, normalized, confidence, basis, day: observedOn,
    product: {
      id: fact.id, claim: `${scope.entity}（${scope.region}，${scope.period}）${statement}（${observedOn}）。`,
      value: normalized, unit: basis.unit, scope: scopeLine, quote, confidence, source: sourceProjection(meta, primary.locator.label),
    },
  };
}

function derived(fact, resolved, records) {
  const { formula: { operation, inputs, basis }, scope } = fact;
  const [a, b] = inputs.map((id) => resolved.get(id));
  const differenceUnit = a?.basis?.unit === "%" ? "pp" : a?.basis?.unit;
  if (typeof a?.normalized !== "number" || typeof b?.normalized !== "number" || !a.primary || !b.primary || [a, b].some((entry) =>
    entry.scope.metric !== a.scope.metric || entry.scope.region !== scope.region || entry.scope.entity !== scope.entity ||
    canonicalJson(entry.basis) !== canonicalJson(a.basis)) || a.day >= b.day ||
    basis.denominator !== a.basis.denominator || basis.basePeriod !== a.scope.period ||
    (operation === "difference" && basis.unit !== differenceUnit) || (operation === "percent-change" && (basis.unit !== "%" || a.normalized <= 0))) {
    return { checks: [], reason: "推算缺少已核实的同口径按时序输入" };
  }
  const calculated = operation === "difference" ? b.normalized - a.normalized : (b.normalized - a.normalized) / a.normalized * 100;
  const normalized = Number(calculated.toFixed(6));
  if (!Number.isFinite(normalized) || Math.abs(normalized) > Number.MAX_SAFE_INTEGER) return { checks: [], reason: "推算超出数值范围" };
  return {
    checks: [], normalized, primary: b.primary, confidence: "estimate", basis, day: b.day,
    product: {
      id: fact.id, claim: `${scope.entity}（${scope.region}，${scope.period}）的${scope.metric}约为${normalized}${basis.unit === "pp" ? "个百分点" : basis.unit}（按${a.scope.period}至${b.scope.period}同口径值推算）。`,
      value: normalized, unit: basis.unit, scope: scopeText(scope, basis, b.day),
      confidence: "estimate", source: sourceProjection(records.get(b.primary).meta, b.product.source.locator),
    },
  };
}

export function verifyResearch(topic, worksheet, snapshots) {
  const { asOf, sources, facts } = worksheet;
  const records = materialize(sources, snapshots);
  const resolved = new Map();
  for (const fact of facts) {
    const result = fact.observations ? observed(fact, records, asOf) : derived(fact, resolved, records);
    resolved.set(fact.id, { ...result, scope: fact.scope });
  }
  const evidence = {
    version: 1, asOf, sources: [...records.values()].map(({ meta }) => meta),
    facts: facts.map(({ id, key, scope, formula }) => {
      const { checks, primary, confidence, normalized, reason } = resolved.get(id);
      return { id, key, scope, checks, ...(formula && { formula }), ...(reason
        ? { status: "unresolved", reason } : { status: "verified", primary, confidence, normalized }) };
    }),
  };
  const unresolved = evidence.facts.filter(({ status }) => status === "unresolved");
  const research = {
    topic: topic.question, question: topic.question, asOf,
    facts: [...resolved.values()].flatMap(({ product }) => product ? [product] : []),
    openQuestions: unresolved.map(({ scope, reason }) => `${scope.entity} / ${scope.region} / ${scope.period} / ${scope.metric}：${reason}？`),
  };
  const keyFacts = evidence.facts.filter(({ key }) => key);
  const reason = !research.facts.length || !keyFacts.length || keyFacts.some(({ status }) => status !== "verified")
    ? "key-evidence-unresolved" : null;
  return { evidence, research, reason };
}
