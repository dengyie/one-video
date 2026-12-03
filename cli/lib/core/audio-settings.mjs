export const LOUDNESS_DEFAULTS = { target: -16, tolerance: 2, maxTruePeak: -1 };

export function shadowNormalization(config) {
  const { target, tolerance, maxTruePeak } = { ...LOUDNESS_DEFAULTS, ...config.qc?.loudness };
  return { mode: "two-pass-linear", targetLufs: target, toleranceLu: tolerance,
    pcmTruePeakDbtp: Math.min(maxTruePeak, -1.5), deliveryTruePeakDbtp: maxTruePeak };
}
