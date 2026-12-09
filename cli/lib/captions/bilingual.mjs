import { captionRowWidth, wrapCaption } from "../../../shared/captionwrap.mjs";
import { captionPlateMetrics, deviceCaptionSlot, hardCaptionBox, translationMetrics } from "../../../shared/safe-layout.mjs";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function bilingualConfig(config, errors) {
  if (!config) return undefined;
  try {
    const [sourceLanguage, translationLanguage] = [config.sourceLanguage, config.translationLanguage]
      .map((tag) => new Intl.Locale(tag).toString());
    if (sourceLanguage === translationLanguage) throw new RangeError();
    return { sourceLanguage, translationLanguage, sourceBurnIn: config.sourceBurnIn !== false,
      translationBurnIn: config.translationBurnIn !== false, exportTranslation: config.exportTranslation === true };
  } catch {
    errors.push("captions.bilingual requires two distinct language tags");
    return undefined;
  }
}

export function bindTranslations(scene, authored, aspect, bilingual, errors, sourceLines = scene.lines) {
  const entries = authored?.captionTranslations?.[aspect] ?? [];
  const byLine = new Map();
  if (!bilingual) {
    if (Object.values(authored?.captionTranslations ?? {}).some((lines) => lines.length)) {
      errors.push(`scene "${scene.id}" captionTranslations requires captions.bilingual`);
    }
    return byLine;
  }
  const seen = new Set();
  for (const entry of entries) {
    const label = `scene "${scene.id}" captionTranslations.${aspect} line ${entry.line}`;
    const index = entry.line - 1;
    const line = sourceLines[index];
    if (seen.has(index)) errors.push(`${label}: duplicate translation`);
    else if (!line || line.text !== entry.source) errors.push(`${label}: source does not match the aligned caption line`);
    else if (entry.text.trim()) byLine.set(index, entry);
    seen.add(index);
  }
  return byLine;
}

export function translationFor(item, entry, scene, config, bilingual, { width, height, captionY }) {
  const { text, shortText, origin } = entry;
  if (config.enabled === false || !bilingual.translationBurnIn || scene.captions === false) return { text, origin };
  const portrait = height >= width * 1.5;
  const u = Math.min(width, height) / 1080;
  const slot = deviceCaptionSlot(height, u, portrait);
  const preset = item.preset ?? config.preset;
  const { padX, letterSpacing } = captionPlateMetrics(u, portrait, preset);
  const { fontSize } = translationMetrics(u, portrait);
  const room = (width * slot.width - 2 * padX) * 0.94;
  const rate = /^(zh|ja|ko)(-|$)/.test(bilingual.translationLanguage) ? 9 : 17;
  const y = scene.type !== "device" ? captionY?.get(scene.id) : undefined;
  for (const candidate of [text, shortText]) {
    if (!candidate?.trim()) continue;
    const count = [...graphemes.segment(candidate)].filter(({ segment }) => /\S/u.test(segment)).length;
    if (count > rate * (item.end - item.start) + 1e-6) continue;
    const rows = wrapCaption(candidate.trim(), room, fontSize, letterSpacing).map(({ text }) => text);
    if (rows.length > 2 || rows.some((row) => captionRowWidth(row, fontSize, letterSpacing) > room)) continue;
    const box = hardCaptionBox({ ...item, y, translation: { rows } }, width, height, portrait, preset, config.wrap, bilingual.sourceBurnIn);
    if (scene.type === "device" ? box[3] - box[1] > 1 - (slot.top + slot.bottom) / height : box[3] > 1 || box[1] < 0) continue;
    return { text, origin, rows };
  }
  return { text, origin };
}
