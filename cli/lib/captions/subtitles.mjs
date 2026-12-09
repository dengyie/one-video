// Subtitle files: compiled caption items → SRT / WebVTT.
const pad = (n, w = 2) => String(n).padStart(w, "0");

export function srtTime(sec) {
  const ms = Math.round(sec * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(captions) {
  return captions.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");
}

export function toVtt(captions) {
  return "WEBVTT\n\n" + captions.map((c) => {
    const text = c.externalCue === undefined ? c.text : c.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `${srtTime(c.start).replace(",", ".")} --> ${srtTime(c.end).replace(",", ".")}\n${text}\n`;
  }).join("\n");
}

export function optionalCaptionTrack(captions, aspectTag) {
  const { bilingual, items } = captions;
  if (!bilingual) return { files: {} };
  const captionTracks = { sourceLanguage: bilingual.sourceLanguage, translationLanguage: bilingual.translationLanguage };
  if (!bilingual.exportTranslation) return { files: {}, captionTracks };
  const translated = items.flatMap(({ start, end, translation }) => translation && end > start
    ? [{ start, end, text: translation.text, origin: translation.origin }] : []);
  if (!translated.length) return { files: {}, captionTracks };
  const base = ["captions", aspectTag, bilingual.translationLanguage].filter(Boolean).join(".");
  const srt = base + ".srt", vtt = base + ".vtt";
  const origins = [...new Set(translated.map(({ origin }) => origin))];
  const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const cues = translated.map((cue) => ({ ...cue, text: escape(cue.text) }));
  return { files: { [srt]: toSrt(translated), [vtt]: toVtt(cues) },
    captionTracks: { ...captionTracks, translation: { srt, vtt, origins } } };
}

export function obsoleteOptionalCaptionFiles(previous, current) {
  const names = (publish) => [publish, ...(publish?.formats ?? [])].flatMap((cut) => {
    const track = cut?.captionTracks?.translation;
    const translations = track ? [track.srt, track.vtt].filter((file) =>
      /^captions\.(?:(?:16x9|9x16|1x1|4x5)\.)?[a-z]{2,8}(?:-[a-z0-9]{1,8})*\.(?:srt|vtt)$/i.test(file)) : [];
    const sidecars = [cut?.ass?.source?.file, cut?.ass?.translation?.file].filter((file) =>
      /^captions(?:\.(?:16x9|9x16|1x1|4x5))?(?:\.[a-z]{2,8}(?:-[a-z0-9]{1,8})*)?\.ass$/i.test(file));
    return [...translations, ...sidecars];
  });
  const kept = new Set(names(current));
  return [...new Set(names(previous))].filter((file) => !kept.has(file));
}
