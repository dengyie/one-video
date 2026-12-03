import { qcEvidence } from "./evidence.mjs";

function luminance(rgb) {
  const linear = rgb.map((c) => c / 255).map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(color, background, alpha = 1) {
  const fg = luminance(color.map((v, i) => v * alpha + background[i] * (1 - alpha)));
  const bg = luminance(background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

export function regionContrast({ rgb, w, h }, { box: [left, top, right, bottom], color, alpha, large }) {
  const ratios = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 15; x++) {
    const col = Math.min(w - 1, Math.floor((left + (right - left) * (x + 0.5) / 15) * w));
    const row = Math.min(h - 1, Math.floor((top + (bottom - top) * (y + 0.5) / 5) * h));
    const i = (row * w + col) * 3;
    ratios.push(contrastRatio(color, [rgb[i], rgb[i + 1], rgb[i + 2]], alpha));
  }
  const ratio = ratios.sort((a, b) => a - b)[Math.floor((ratios.length - 1) * 0.1)];
  const minimum = large ? 3 : 4.5;
  return { ratio, minimum, pass: ratio >= minimum };
}

export async function contrastReport(timeline, frames, readPixels, samplePlan) {
  const scenes = new Map(timeline.scenes.map(({ id }) => [id, { scene: id, samples: 0, worst: {}, failed: new Map() }]));
  for (const { frame, file, scene, regions, background } of frames) {
    if (!regions.length) continue;
    const pixels = await readPixels(background);
    for (const region of regions) {
      const entry = scenes.get(region.scene ?? scene);
      if (!entry) continue;
      const { kind, text } = region;
      const finding = { kind, text, frame, file, ...regionContrast(pixels, region), ...(samplePlan && { box: region.box }) };
      const margin = (v) => v.ratio / v.minimum;
      entry.samples++;
      if (!entry.worst[kind] || margin(finding) < margin(entry.worst[kind])) entry.worst[kind] = finding;
      if (!finding.pass) {
        const key = JSON.stringify([kind, text]);
        const previous = entry.failed.get(key);
        if (!previous || margin(finding) < margin(previous)) entry.failed.set(key, finding);
      }
    }
  }
  const rows = [...scenes.values()].map(({ failed, ...s }) => ({ ...s, failures: [...failed.values()] }));
  const report = { pass: rows.every((s) => !s.failures.length), scenes: rows };
  if (!samplePlan) return report;
  const byFrame = new Map(frames.map((f) => [f.frame, f]));
  const coverage = samplePlan.coverage.map((item) => item.kind === "caption" && item.status === "sampled"
    && !byFrame.get(item.frame)?.regions.some((r) => r.kind === "caption" && (r.scene ?? byFrame.get(item.frame).scene) === item.scene)
    ? { ...item, status: "missing_caption" } : item);
  const findings = rows.flatMap(({ scene, failures }) => failures.map(({ frame, ratio, minimum, box, file, text }) => ({
    id: "contrast", status: "fail", scene, fromFrame: frame, toFrameExclusive: frame + 1,
    measurement: ratio, threshold: minimum, evidence: [{ file, box }], hint: `Improve background contrast behind "${text}".`,
  })));
  for (const item of coverage) if (item.status !== "sampled") {
    const frame = byFrame.get(item.frame);
    findings.push({
      id: "preview-coverage", status: frame ? "warn" : "not_checked", scene: item.scene,
      ...(frame && { fromFrame: frame.frame, toFrameExclusive: frame.frame + 1, evidence: [{ file: frame.file }] }),
      hint: `${item.kind}: ${item.status}`,
    });
  }
  return { ...report, evidence: qcEvidence(findings, { aspect: timeline.aspect, fps: timeline.fps, coverage,
    samples: samplePlan.frames.map(({ frame, scene, reasons }) => ({ frame, scene, reasons, file: byFrame.get(frame)?.file })) }) };
}

export function contrastIssues(report, fps) {
  return report.scenes.flatMap(({ scene, failures }) => failures.map(({ ratio, minimum, text, kind, frame }) => ({
    level: "error", gate: "contrast",
    msg: `scene "${scene}" ${kind} "${text}" at ${(frame / fps).toFixed(2)}s has ${ratio.toFixed(2)}:1 contrast (needs ${minimum}:1)`,
    at: { scene, from: frame / fps, to: frame / fps, field: kind === "caption" ? "captions" : "props" },
  })));
}
