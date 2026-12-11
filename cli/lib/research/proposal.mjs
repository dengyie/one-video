import { proposalGuidance } from "../prompts/proposal.mjs";

const safeText = (text) => text.replace(/[\r\n]+/g, " ").replace(/[&<>]/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]).replace(/[\\`*_{}\[\]~!|]/g, "\\$&");

function briefThesis({ id, claim, value, unit, confidence }, limit) {
  if (claim.length + limit.length <= 240) return claim + limit;
  const prefix = `已审事实 ${id}：`;
  const suffix = `。${limit}`;
  const measured = typeof value === "number";
  const result = measured ? `${confidence === "estimate" ? "约" : ""}${value}${unit === "pp" ? "个百分点" : unit ?? ""}`
    : value ?? claim;
  const room = 240 - prefix.length - suffix.length;
  const summary = result.length <= room ? result
    : `“${result.slice(0, room - 3).replace(/[\uD800-\uDBFF]$/, "")}…”`;
  return prefix + summary + suffix;
}

export function draftProposal(research, evidence) {
  const facts = new Map(research.facts.map((fact) => [fact.id, fact]));
  const keyClaims = evidence.facts.filter(({ key, status }) => key && status === "verified").map(({ id }) => id);
  if (facts.size !== research.facts.length || !keyClaims.length || keyClaims.some((id) => !facts.has(id))) {
    throw new Error("proposal needs uniquely identified reviewed facts");
  }
  const keyFacts = keyClaims.map((id) => facts.get(id));
  const { audience, promise, tone, exclusions } = proposalGuidance;
  const limit = "结论只限已审事实所述对象、时段与测量口径；不向其他范围外推。";
  const conclusion = keyFacts[0].claim;
  const thesis = briefThesis(keyFacts[0], limit);
  const intent = { audience, promise, thesis, tone, keyClaims };
  const sections = keyFacts.map(({ id, claim, source, scope, confidence }, index) => {
    const question = index === 0 ? "先看哪个可核查的事实？" : "下一条证据说的是同一个范围吗？";
    const attribution = confidence === "reported" ? `据${safeText(source.publisher)}转述：` : "";
    return `- 证据：${question} → ${attribution}${safeText(claim)} [${id}] · 原文证据卡（${safeText(scope)}）`;
  });
  const proposal = [
    `# 提案：${safeText(research.topic)}`, "",
    "待人工审阅，未签核。", "",
    `- **受众**：${audience}`,
    `- **承诺**：${promise}`,
    `- **结论与适用边界**：${safeText(conclusion)}${limit} 截止 ${research.asOf}。`,
    "- **制作范围**：先审事实叙述；时长、画幅与风格待人工确认，竖版单独审阅。",
    "", "## 观众的逐段追问", "",
    "- 开场：我们实际能核查什么？ → 只提证据能够回答的问题 · 标题卡",
    ...sections,
    `- 收束：这些证据能说明什么、不能说明什么？ → ${safeText(conclusion)}${limit} · 总结卡`,
    "", "## 明确不讲", "", `- ${exclusions}`,
    ...(research.openQuestions ?? []).map((question) => `- 未决（不作结论）：${safeText(question)}`), "",
  ].join("\n");
  return { proposal, intent };
}
