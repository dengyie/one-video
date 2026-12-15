function rmsDb(pcm, windows) {
  let sum = 0, count = 0;
  for (const [start, end] of windows) {
    for (let i = 2 * start; i < Math.min(pcm.length, 2 * end); i++) {
      sum += pcm[i] ** 2;
      count++;
    }
  }
  return count && sum > 0 ? 10 * Math.log10(sum / count) : null;
}

export function measurePauseBed(voice, music, manifest, target) {
  const { speechWindows, sampleRate, totalSamples, fps, soundDirection } = manifest;
  const pad = Math.round(0.35 * sampleRate);
  const min = Math.round(0.3 * sampleRate);
  const pauses = [];
  const speech = speechWindows.map(({ startSample, endSample }) => [startSample, endSample]).sort(([a], [b]) => a - b);
  let cursor = 0;
  for (const [start, end] of [...speech, [totalSamples, totalSamples]]) {
    if (start - pad - cursor - pad >= min) pauses.push([cursor + pad, start - pad]);
    cursor = Math.max(cursor, end);
  }
  const quiet = soundDirection?.scenes.flatMap(({ music: windows }) => windows.filter((w) => w.mode === "silent")) ?? [];
  const eligible = quiet.reduce((spans, { fromFrame, toFrame }) => {
    const start = Math.round(fromFrame * sampleRate / fps) - pad, end = Math.round(toFrame * sampleRate / fps) + pad;
    return spans.flatMap(([a, b]) => b <= start || a >= end ? [[a, b]] : [[a, start], [end, b]].filter(([x, y]) => y - x >= min));
  }, pauses);
  const voiceDb = rmsDb(voice, speech);
  if (voiceDb === null || !eligible.length) return { status: "not_checked", target, reason: voiceDb === null ? "no measured speech" : "no eligible pauses" };
  const windows = eligible.map(([startSample, endSample]) => {
    const bedDb = rmsDb(music, [[startSample, endSample]]);
    const dbBelowVoice = bedDb === null ? null : voiceDb - bedDb;
    return { startSample, endSample, dbBelowVoice, pass: dbBelowVoice !== null && dbBelowVoice >= target[0] && dbBelowVoice <= target[1] };
  });
  return { status: windows.every((w) => w.pass) ? "pass" : "fail", target, voiceDb, windows };
}
