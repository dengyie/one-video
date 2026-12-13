export function wordStartReport([startMs, endMs], reference, estimates) {
  const byOffset = new Map(estimates.filter((word) => word.timingSource === "estimated").map((word) => [word.offset, word]));
  const uncovered = [], outliers = [];
  let compared = 0, totalError = 0, maxAbsMs = 0, cursor = startMs;
  const gap = (startMs, endMs, reason) => {
    if (endMs > startMs) uncovered.push({ startMs, endMs, reason });
  };
  for (const word of reference) {
    gap(cursor, word.startMs, "no-measured-anchor");
    cursor = word.endMs;
    if (word.timingSource !== "measured-asr") {
      gap(word.startMs, word.endMs, "unmeasured-reference");
      continue;
    }
    const estimate = byOffset.get(word.offset);
    if (!estimate || estimate.text !== word.text) {
      gap(word.startMs, word.endMs, "no-estimated-match");
      continue;
    }
    const errorMs = estimate.startMs - word.startMs;
    const absolute = Math.abs(errorMs);
    compared++;
    totalError += absolute;
    maxAbsMs = Math.max(maxAbsMs, absolute);
    if (absolute > 150) outliers.push({ text: word.text, startMs: word.startMs, errorMs });
  }
  gap(cursor, endMs, "no-measured-anchor");
  return { compared, maeMs: compared ? totalError / compared : null, maxAbsMs: compared ? maxAbsMs : null, outliers, uncovered };
}
