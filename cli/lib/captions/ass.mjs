import { captionEmphasisRuns } from "../../../shared/caption-emphasis.mjs";
import { captionRowWidth, wrapCaption } from "../../../shared/captionwrap.mjs";
import { captionAnchor, captionPlateMetrics, deviceCaptionSlot, translationMetrics } from "../../../shared/safe-layout.mjs";

const writeNumber = (n) => String(Math.round(n * 100) / 100);
const centiseconds = (sec) => Math.round(sec * 100 * (1 + Number.EPSILON));
const byte = (n) => Math.round(n).toString(16).padStart(2, "0").toUpperCase();
const bgr = ([r, g, b]) => byte(b) + byte(g) + byte(r);
const alpha = (opacity) => byte(255 * (1 - opacity));
const hexRgb = (color) => /^#[0-9a-f]{6}$/i.test(color) ? color.slice(1).match(/../g).map((v) => parseInt(v, 16))
  : /^#[0-9a-f]{3}$/i.test(color) ? [...color.slice(1)].map((v) => parseInt(v + v, 16)) : null;

function plateColor(color) {
  const hex = hexRgb(color);
  const css = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d*(?:\.\d+)?))?\s*\)$/i.exec(color);
  const rgb = hex ?? css?.slice(1, 4).map(Number);
  const opacity = Number(css?.[4] ?? 1);
  return rgb?.every((v) => v <= 255) && opacity <= 1 ? { rgb, opacity } : null;
}

function time(cs) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

const validInterval = ({ start, end }) => Number.isFinite(start) && Number.isFinite(end)
  && start >= 0 && end > start && Number.isSafeInteger(centiseconds(end));

function escapeText(text) {
  return text.replace(/[\\{}\u0000-\u001F\u007F]/g, (c) => c === "\\" ? "\\\u2060" : c === "{" || c === "}" ? "\\" + c : " ");
}

const protectAssWord = (word) => /[\p{Script=Cyrillic}\p{Script=Arabic}]/u.test(word);

function rowsFor(text, room, fontSize, letterSpacing) {
  let offset = 0;
  return text.split(/(\r\n|\r|\n)/).flatMap((part, i) => {
    const start = offset;
    offset += part.length;
    return i % 2 ? [] : wrapCaption(part, room, fontSize, letterSpacing, false, protectAssWord)
      .map((row) => ({ ...row, start: start + row.start }));
  });
}

function rectangle(width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2), w = width, h = height;
  if (!r) return `m 0 0 l ${w} 0 ${w} ${h} 0 ${h}`;
  const k = r * 0.55228475;
  const p = (...coords) => coords.map(writeNumber).join(" ");
  return `m ${p(r, 0)} l ${p(w - r, 0)} b ${p(w - r + k, 0, w, r - k, w, r)} l ${p(w, h - r)} b ${p(w, h - r + k, w - r + k, h, w - r, h)} l ${p(r, h)} b ${p(r - k, h, 0, h - r + k, 0, h - r)} l ${p(0, r)} b ${p(0, r - k, r - k, 0, r, 0)}`;
}

function script(timeline, cues, translated) {
  const { width, height, captions, theme } = timeline;
  const u = Math.min(width, height) / 1080, portrait = height >= width * 1.5;
  const slot = deviceCaptionSlot(height, u, portrait);
  const margin = Math.round(width * (1 - slot.width) / 2);
  const devices = new Set(timeline.scenes?.filter((s) => s.type === "device").map((s) => s.id));
  const firstFamily = /^\s*(?:"([^"]+)"|'([^']+)'|([^,]+))/.exec(theme?.fonts?.body ?? "");
  const family = firstFamily?.slice(1).find(Boolean)?.trim();
  const font = family && !/[\u0000-\u001f,]/.test(family) && !/^(sans-serif|serif|monospace|system-ui)$/i.test(family)
    ? family : /^serif$/i.test(family) ? "Noto Serif CJK SC" : "Noto Sans CJK SC";
  const degradations = new Set(cues.length ? ["burn-in display windows, fades and CSS text shadows are not exported"] : []);
  const note = (reason) => degradations.add(reason);
  const color = (value, fallback, label) => {
    const rgb = hexRgb(value);
    if (!rgb && value !== undefined) note(`unsupported ${label}; using ${fallback}`);
    return bgr(rgb ?? hexRgb(fallback));
  };
  const size = writeNumber(translated ? translationMetrics(u, portrait).fontSize : captionPlateMetrics(u, portrait).fontSize);
  const detectBidiDirection = -1;
  const styles = [
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${font},${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,${writeNumber(0.5 * u)},0,1,0,0,8,${margin},${margin},0,${detectBidiDirection}`,
  ];
  const events = [];
  for (const cue of cues) {
    const preset = cue.preset ?? captions.preset;
    const style = cue.style ?? captions.style ?? "line";
    const text = translated ? cue.translation.text : cue.text;
    if (!translated && style !== "line") note(`${style}: exported as a static full line without animation, reading highlights or word cards`);
    const metrics = captionPlateMetrics(u, portrait, preset, captions.gradient === true);
    const { padX, padY, borderRadius, letterSpacing } = metrics;
    const { fontSize, lineHeight } = translated ? translationMetrics(u, portrait) : metrics;
    const room = width * slot.width - 2 * padX;
    const rows = rowsFor(text, room, fontSize, letterSpacing);
    const widest = Math.max(...rows.map((row) => captionRowWidth(row.text, fontSize, letterSpacing)));
    const scale = widest > room ? 100 * room / widest : 100;
    if (scale < 100) note("an unbreakable line was horizontally fitted to the safe width");
    const plateWidth = Math.min(widest, room) + 2 * padX;
    const plateHeight = rows.length * fontSize * lineHeight + 2 * padY;
    const device = devices.has(cue.scene);
    const anchor = device ? slot : captionAnchor(height, u, portrait, cue, preset);
    const preferredTop = anchor.top !== undefined ? anchor.top + (device ? Math.max(0, (height - slot.top - slot.bottom - plateHeight) / 2) : 0)
      : height - anchor.bottom - plateHeight;
    const top = device ? preferredTop : Math.max(0, Math.min(preferredTop, height - plateHeight));
    const clip = device ? `\\clip(0,${Math.round(slot.top)},${width},${Math.round(height - slot.bottom)})` : "";
    if (device && plateHeight > height - slot.top - slot.bottom) note("a caption exceeded the device slot and was clipped");
    if (!device && plateHeight > height) note("a caption exceeded the frame height and was clipped");
    else if (top !== preferredTop) note("a caption was shifted to fit within the frame");
    const start = centiseconds(cue.start), end = Math.max(start + 1, centiseconds(cue.end));
    const dialogue = (layer, body) => `Dialogue: ${layer},${time(start)},${time(end)},Caption,,0,0,0,,${body}`;
    if (metrics.solidPlate) note("caption gradient plates are exported as a solid plate");
    const presetPlate = metrics.solidPlate ?? (metrics.plate && plateColor(metrics.plate.background));
    let plate = presetPlate ?? { rgb: [0, 0, 0], opacity: 0.86 };
    if (!presetPlate && theme?.captionBg) {
      const bg = plateColor(theme.captionBg);
      if (bg) {
        const shade = 119 / 255, base = bg.opacity * (1 - shade);
        plate = { rgb: bg.rgb.map((v) => v * base / (shade + base)), opacity: shade + base };
      } else note("unsupported theme caption background; using a solid black plate");
    }
    const ink = translated || presetPlate ? "FFFFFF" : color(theme?.captionText ?? theme?.colors?.text, "#FFFFFF", "theme caption color");
    const emphasis = !translated && cue.emphasis?.length
      ? color(metrics.highlight ?? theme?.captionHighlight ?? theme?.colors?.highlight, "#FFDF77", "theme emphasis color") : undefined;
    const body = rows.map(({ text: row, start: offset }) => !emphasis ? escapeText(row)
      : captionEmphasisRuns(row, cue.emphasis, offset).map(({ text: part, emphasized }) => emphasized
        ? `{\\b800\\1c&H${emphasis}&}${escapeText(part)}{\\b600\\1c&H${ink}&}` : escapeText(part)).join("")).join("\\N");
    const position = (x, y) => `\\pos(${writeNumber(x)},${writeNumber(y)})`;
    events.push(
      dialogue(0, `{\\an7${position((width - plateWidth) / 2, top)}${clip}\\1c&H${bgr(plate.rgb)}&\\1a&H${alpha(plate.opacity)}&\\p1}${rectangle(plateWidth, plateHeight, borderRadius)}{\\p0}`),
      dialogue(1, `{\\an5${position(width / 2, top + plateHeight / 2)}${clip}\\b${translated ? 500 : 600}\\1c&H${ink}&\\fscx${writeNumber(scale)}}${body}`),
    );
  }
  return {
    text: ["[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`, "WrapStyle: 2",
      "", ...styles, "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...events, ""].join("\n"),
    degradations: [...degradations],
  };
}

export function optionalAssTracks(timeline, enabled, aspectTag) {
  if (enabled !== true) return { files: {} };
  const { width, height, captions } = timeline;
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("ASS export requires positive integer timeline dimensions");
  }
  const base = ["captions", aspectTag].filter(Boolean).join(".");
  const { bilingual } = captions;
  const cues = captions.items.filter(validInterval);
  const files = {};
  const track = (items, filename, language, provenance, translated = false) => {
    const { text, degradations } = script(timeline, items, translated);
    files[filename] = text;
    return { file: filename, ...(language && { language }), cues: items.length, provenance, degradations };
  };
  const source = track(cues, base + ".ass", bilingual?.sourceLanguage, captions.source ?? { kind: "compiled" });
  if (cues.length !== captions.items.length) source.degradations.push("cues with invalid or nonpositive intervals were skipped");
  const ass = { playRes: { width, height }, source };
  if (bilingual?.exportTranslation) {
    const translations = cues.filter((c) => c.translation?.text);
    if (translations.length) ass.translation = track(translations, `${base}.${bilingual.translationLanguage}.ass`,
      bilingual.translationLanguage, { kind: "translation", origins: [...new Set(translations.map((c) => c.translation.origin))] }, true);
  }
  return { files, ass };
}
