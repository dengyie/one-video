import { verifyScenePronunciation } from "../voice/pronunciation.mjs";

const text = (value) => typeof value === "string" && value.trim().length > 0;
export const interval = (scope) => Number.isFinite(scope?.fromSec) && Number.isFinite(scope?.toSec) &&
  scope.fromSec >= 0 && scope.toSec > scope.fromSec;
export const scoped = (scope) => text(scope?.scene) || interval(scope);

export function uncovered(id, scope, reason) {
  return { id, scope, status: "not_covered", coverage: "not_covered", reason, evidence: [] };
}

export function boundShot({ scope, expected, observed, source } = {}) {
  const id = "shot-reference";
  if (!scoped(scope) || ![expected, observed, source].every(text)) {
    return uncovered(id, scope, "Need the approved and observed shot IDs and a scoped evidence reference.");
  }
  return { id, scope, status: expected === observed ? "pass" : "fail", coverage: "reference-only",
    evidence: [{ expected, observed, source }] };
}

export function dialogueDominance({ scope, voiceRmsDbfs, backingRmsDbfs, source } = {}) {
  const id = "dialogue-dominance";
  if (!interval(scope) || !text(source) ||
      ![voiceRmsDbfs, backingRmsDbfs].every((db) => Number.isFinite(db) && db <= 0)) {
    return uncovered(id, scope, "Need aligned post-gain voice and combined BGM/SFX RMS measurements for the same speech window.");
  }
  const limitDb = 12;
  const backingOverVoiceDb = backingRmsDbfs - voiceRmsDbfs;
  return { id, scope, status: backingOverVoiceDb >= limitDb ? "fail" : "pass", coverage: "level-proxy",
    evidence: [{ voiceRmsDbfs, backingRmsDbfs, backingOverVoiceDb, limitDb, source }] };
}

export function spokenPronunciation({ scope, expectedText, transcript, lexicon, properNouns, minConfidence, source } = {}) {
  const id = "spoken-pronunciation";
  const txObj = typeof transcript === "string" ? { text: transcript } : transcript;
  if (!scoped(scope) || !text(expectedText) || !text(txObj?.text) || !text(source)) {
    return uncovered(id, scope, "Need expected script text, a transcript of the delivered narration audio, and a scoped evidence reference.");
  }
  const res = verifyScenePronunciation({
    sceneId: scope.scene ?? "segment",
    text: expectedText,
    lexicon,
    properNouns,
    transcript: txObj,
    minConfidence,
  });
  if (res.status === "not_covered") return uncovered(id, scope, res.reason);
  return {
    id,
    scope,
    status: res.status,
    coverage: "transcript-only",
    detail: res.findings.map((f) => f.detail).join("; "),
    evidence: [{ expectedText, transcript: res.transcript, findings: res.findings, notCovered: res.notCovered, source }],
  };
}
