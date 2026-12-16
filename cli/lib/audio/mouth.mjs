const round = (x) => Math.round(x * 1000) / 1000;

export function mouthEnvelope({ samples, sampleRate, channels }, fps, frames) {
  const length = Math.min(frames, Math.ceil(samples.length / channels / sampleRate * fps));
  const rms = Array.from({ length }, (_, frame) => {
    const start = Math.floor(frame * sampleRate / fps) * channels;
    const end = Math.min(samples.length, Math.floor((frame + 1) * sampleRate / fps) * channels);
    let energy = 0;
    for (let i = start; i < end; i++) energy += samples[i] ** 2;
    return end > start ? Math.sqrt(energy / (end - start)) : 0;
  });
  const active = rms.filter((r) => r > 80).sort((a, b) => a - b);
  const peak = active[Math.floor(active.length * 0.9)] ?? 0;
  const gate = Math.max(80, peak * 0.025);
  const levels = rms.map((r) => r > gate ? Math.min(1, ((r - gate) / Math.max(1, peak - gate)) ** 0.6) : 0);
  return levels.map((level, i) => level === 0 ? 0 :
    round(0.76 * level + 0.12 * ((levels[i - 1] ?? level) + (levels[i + 1] ?? level))));
}

export function estimatedMouthEnvelope(lines, fps, frames) {
  const length = Math.min(frames, Math.ceil(Math.max(0, ...lines.map(({ end }) => end)) * fps));
  const track = Array(length).fill(0);
  for (const { text, start, end } of lines) {
    if (end <= start || !text?.trim()) continue;
    const rate = Math.max(2, Math.min(6, [...text].filter((c) => /[\p{L}\p{N}]/u.test(c)).length / (end - start)));
    for (let f = Math.max(0, Math.ceil(start * fps)); f < Math.min(length, Math.ceil(end * fps)); f++) {
      const t = f / fps - start;
      const edge = Math.min(1, t / 0.065, (end - f / fps) / 0.065);
      track[f] = Math.max(track[f], round(edge * 0.6 * Math.abs(Math.sin(Math.PI * rate * t))));
    }
  }
  return track;
}
