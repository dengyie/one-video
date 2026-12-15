const latinEnd = /[\p{Script=Latin}\p{N}\p{M}]$/u;
const latinStart = /^[\p{Script=Latin}\p{N}\p{M}]/u;
const separator = (left, right) => latinEnd.test(left) && latinStart.test(right) ? " " : "";
const numericSeparator = /(?<=\p{Nd})(?:\.(?=\p{Nd})|,(?=\p{Nd}{3}(?!\p{Nd})))/uy;
const parts = new RegExp(`(?:[\\p{L}\\p{N}\\p{M}]|${numericSeparator.source})+`, "gu");
const key = (text) => (text.replace(/[，、]/gu, " ").normalize("NFKC").toLowerCase().match(parts) ?? [])
  .reduce((joined, part) => joined + separator(joined, part) + part, "");

export function narrationEntries({ enabled, lines, timing, duration, scene, warnings }) {
  if (!enabled) return () => undefined;
  let runs;
  const find = (term) => {
    runs ??= lines.flatMap((line, i) => {
      if (line.lineTimingSource === "imported-line") return [];
      const found = [];
      let run;
      for (const w of timing(i)?.words ?? []) {
        if (w.timingSource !== "measured-asr" || typeof w.text !== "string" || !Number.isFinite(w.start) || w.start < line.start ||
            !Number.isFinite(w.end) || w.end <= w.start || w.end > line.end) {
          run = undefined;
          continue;
        }
        const text = key(w.text);
        if (!text) continue;
        if (!run) found.push(run = { text: "", starts: new Map() });
        run.text += separator(run.text, text);
        run.starts.set(run.text.length, w.start);
        run.text += text;
      }
      return found;
    });
    const needle = key(term);
    if (!needle) return;
    for (const run of runs) {
      for (const [i, start] of run.starts) {
        if (!run.text.startsWith(needle, i) || start >= duration) continue;
        const end = i + needle.length;
        numericSeparator.lastIndex = end;
        if (numericSeparator.test(run.text) || separator(needle, run.text.slice(end))) continue;
        return start;
      }
    }
  };
  return (element, label) => {
    if (!element.narrationTerm || element.settled || element.at !== undefined || element.cue !== undefined) return;
    const t = find(element.narrationTerm);
    if (t === undefined) warnings.push(`scene "${scene}" ${label}: no measured narration match for "${element.narrationTerm}"; keeping the default entrance`);
    return t;
  };
}
