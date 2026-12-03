export function qcEvidence(findings, metadata = {}) {
  return { schemaVersion: 1, findings, ...metadata };
}

export function frameLocation(timeline, fromFrame, toFrameExclusive, offsetFrame = 0) {
  const scenes = timeline.scenes.filter((s) =>
    s.from < toFrameExclusive && s.from + s.durationInFrames > fromFrame).map((s) => s.id);
  return {
    ...(scenes.length === 1 ? { scene: scenes[0] } : { scenes }),
    fromFrame, toFrameExclusive, fileFrame: fromFrame - offsetFrame,
  };
}

export function issueEvidence(issue, timeline) {
  const { scene, from, to } = issue.at ?? {};
  const first = Number.isFinite(from) && timeline?.fps ? Math.round(from * timeline.fps) : null;
  return {
    id: issue.gate, status: issue.level === "error" ? "fail" : issue.level === "warn" ? "warn" : "not_checked",
    ...(scene && { scene }),
    ...(first !== null && { fromFrame: first, toFrameExclusive: Math.max(first + 1, Math.ceil((to ?? from) * timeline.fps)) }),
    hint: issue.msg,
  };
}
