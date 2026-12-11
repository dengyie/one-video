import { canonicalJson, sha256 } from "../core/upstream-state.mjs";

const keyOf = (question) => {
  const normalized = question.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
  return normalized.replace(/\?+$/, "").trimEnd() || normalized;
};
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const priority = { eligible: 0, deferred: 1, rejected: 2 };

export function rankTopics(assessments, { timeWindow: { start, end } }) {
  const ranked = assessments.map((assessment) => {
    const { question, ratings, scopeFit, referenceDate, sourceLeads } = assessment;
    const reasons = [];
    if (!scopeFit) reasons.push("outside-scope");
    if (referenceDate && (referenceDate < start || referenceDate > end)) reasons.push("outside-time-window");
    const rejected = reasons.length > 0;
    if (!sourceLeads.length) reasons.push("no-source-leads");
    return {
      id: "topic-" + sha256(keyOf(question)),
      status: rejected ? "rejected" : reasons.length ? "deferred" : "eligible",
      reasons,
      score: Object.values(ratings).reduce((sum, { score }) => sum + score, 0),
      assessment,
    };
  });
  const compareCandidates = (a, b) => priority[a.status] - priority[b.status] || b.score - a.score ||
    compare(a.id, b.id) || compare(canonicalJson(a.assessment), canonicalJson(b.assessment));
  const seen = new Map();
  for (const candidate of ranked.sort(compareCandidates)) {
    const { id } = candidate;
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    if (count === 1) continue;
    candidate.id += "-" + count;
    candidate.status = "rejected";
    candidate.reasons.push("duplicate-question");
  }
  return ranked.sort(compareCandidates);
}
