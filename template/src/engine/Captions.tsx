import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { useLayout, useTimeline } from "./context";
import { clamp01, easeOut, easeOutBack, lerp } from "./motion";
import type { Theme, Timeline } from "./types";
import { captionAnchor, captionPlateMetrics, deviceCaptionSlot, translationMetrics } from "../../../shared/safe-layout.mjs";
import { captionAt, captionPresentationAt, captionSpokenCount, captionWindows, sourceCaptionVisible, translationCaptionVisible } from "../../../shared/caption-timing.mjs";
import { captionEmphasizedAt, captionEmphasisRuns, kineticCaptionTokens } from "../../../shared/caption-emphasis.mjs";
import { wrapCaption } from "../../../shared/captionwrap.mjs";

type Item = Timeline["captions"]["items"][number];
type StyleInput = { item: Item; t: number; progress: number; fadeIn: number; u: number; theme: Theme;
  presentation: ReturnType<typeof captionPresentationAt>; row: { text: string; start: number }; readingHighlight: boolean;
  presetInk?: { color: string; highlight: string } };
type CaptionStyle = (input: StyleInput) => { plate?: React.CSSProperties; content: React.ReactNode };

const EMPHASIS_WEIGHT = 800;
function emphasizedText(text: string, emphasis: Item["emphasis"], color?: string, offset = 0) {
  if (!emphasis?.length) return text;
  return captionEmphasisRuns(text, emphasis, offset).map((run, i) => run.emphasized
    ? <span key={i} style={{ fontWeight: EMPHASIS_WEIGHT, color }}>{run.text}</span> : run.text);
}

const spokenCount = (chars: string[], progress: number) => Math.floor(progress * chars.length + 0.5);
const precedingChars = (text: string, offset: number) => [...text.slice(0, offset)].length;
const CAPTION_STYLES: Record<Exclude<Timeline["captions"]["style"], "none">, CaptionStyle> = {
  line: ({ item, presentation: { offset }, row, theme: { colors }, presetInk }) => ({
    content: emphasizedText(row.text, item.emphasis, presetInk?.highlight ?? colors.highlight, offset + row.start),
  }),
  "word-cards": ({ item, t, u, presentation: { offset: start, card }, row, readingHighlight, presetInk }) => {
    const highlight = presetInk?.highlight ?? "#ffdf77";
    const plate = card ? { background: "rgba(0,0,0,0.86)", color: "#fff" } : undefined;
    if (!card || !readingHighlight) return { plate, content: emphasizedText(row.text, item.emphasis, highlight, start + row.start) };
    let end = 0;
    return {
      plate,
      content: card.page.words.map((word, i) => {
        const begin = end;
        end += word.text.length;
        const from = Math.max(begin, row.start);
        const to = Math.min(end, row.start + row.text.length);
        if (to <= from) return null;
        const active = i === card.active;
        const upcoming = t * 1000 < word.startMs;
        const content = emphasizedText(word.text.slice(from - begin, to - begin), item.emphasis, active ? undefined : highlight, start + from);
        return <span key={i} style={{
          color: active ? "#16130a" : "#fff", opacity: !active && upcoming ? 0.78 : 1,
          background: active ? "#ffdf77" : undefined, borderRadius: 4 * u,
          boxShadow: active ? `0 0 0 ${1 * u}px #ffdf77` : undefined, textShadow: active ? "none" : undefined,
        }}>{content}</span>;
      }),
    };
  },
  karaoke: ({ item, t, presentation: { text, offset: start, card }, row, readingHighlight, theme: { colors }, presetInk }) => {
    if (!readingHighlight) return { content: emphasizedText(row.text, item.emphasis, presetInk?.highlight ?? colors.highlight, start + row.start) };
    const chars = Array.from(row.text);
    const spoken = captionSpokenCount(item, t, card?.page) - precedingChars(text, row.start);
    let offset = start + row.start;
    return { content: chars.map((c, i) => {
      const emphasized = captionEmphasizedAt(item.emphasis, offset);
      offset += c.length;
      return <span key={i} style={{
        color: i < spoken ? presetInk?.highlight ?? colors.highlight : presetInk?.color ?? colors.text,
        opacity: i < spoken ? 1 : 0.78,
        fontWeight: emphasized ? EMPHASIS_WEIGHT : undefined,
      }}>{c}</span>;
    }) };
  },
  kinetic: ({ item, progress, fadeIn, u, presentation: { text, offset }, row, readingHighlight, theme: { colors }, presetInk }) => {
    const start = offset + row.start;
    const spoken = spokenCount(Array.from(item.text), progress) - precedingChars(item.text, offset);
    return {
      plate: {
        transform: `translateY(${(1 - easeOut(fadeIn)) * 18 * u}px) scale(${lerp(0.94, 1, easeOutBack(fadeIn))})`,
        color: "#fff",
        background: "rgba(0,0,0,0.86)",
        backdropFilter: `blur(${8 * u}px)`,
        fontWeight: 700,
      },
      content: !readingHighlight
        ? emphasizedText(row.text, item.emphasis, presetInk?.highlight ?? colors.highlight, start)
        : kineticCaptionTokens(text).map((tok, j) => {
        let charStart = tok.start;
        return (
          <span key={j} style={{ whiteSpace: tok.key ? "nowrap" : undefined }}>
            {tok.chars.map((c, i) => {
              const from = charStart;
              charStart += c.length;
              if (from < row.start || from >= row.start + row.text.length) return null;
              const on = tok.at + i < spoken;
              // Just-spoken characters overshoot slightly, so the eye rides the voice.
              const fresh = on && tok.at + i >= spoken - 2;
              const emphasized = captionEmphasizedAt(item.emphasis, offset + from);
              return (
                <span key={i} style={{
                  display: "inline-block", whiteSpace: "pre",
                  color: tok.key || emphasized ? presetInk?.highlight ?? `color-mix(in srgb, ${colors.accent} 55%, white)` : presetInk?.color ?? "#fff",
                  opacity: on ? 1 : 0.8, transform: fresh ? "translateY(-6%) scale(1.06)" : undefined,
                  fontWeight: emphasized ? EMPHASIS_WEIGHT : undefined,
                }}>{c}</span>
              );
            })}
          </span>
        );
      }),
    };
  },
};

function captionPosition(item: Item, device: boolean, height: number, u: number, portrait: boolean, preset: Timeline["captions"]["preset"]) {
  const slot = deviceCaptionSlot(height, u, portrait);
  const style: React.CSSProperties = device
    ? { top: slot.top, bottom: slot.bottom, alignItems: "center", overflow: "hidden" }
    : captionAnchor(height, u, portrait, item, preset);
  return { style, maxWidth: `${slot.width * 100}%` };
}

export const Captions: React.FC = () => {
  const tl = useTimeline();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { u, width, height, portrait } = useLayout();
  const t = frame / fps;
  const windows = React.useMemo(() => {
    const visible = new Map(tl.scenes.filter((s) => s.captions).map((s) => [
      s.id, { start: s.from / fps, end: (s.from + s.durationInFrames) / fps },
    ]));
    return captionWindows(tl.captions.items.filter((c) => visible.has(c.scene)), visible);
  }, [fps, tl.scenes, tl.captions.items]);
  if (!tl.captions.enabled || tl.captions.style === "none") return null;
  const caption = captionAt(windows, t);
  if (!caption) return null;
  const { item, fadeIn, opacity } = caption;
  const source = sourceCaptionVisible(tl.captions);
  const translation = translationCaptionVisible(tl.captions, item) ? item.translation?.rows : undefined;
  if (!source && !translation) return null;
  const { bilingual } = tl.captions;
  const preset = item.preset ?? tl.captions.preset;
  const style = item.style ?? tl.captions.style;
  const device = tl.scenes.some((s) => s.id === item.scene && s.type === "device");
  const position = captionPosition(item, device, height, u, portrait, preset);
  const { fontSize, lineHeight, padX, padY, letterSpacing, borderRadius, textShadow, plate: presetPlate, highlight } = captionPlateMetrics(u, portrait, preset, tl.captions.gradient === true);
  const { captionBg, captionText, captionHighlight } = tl.theme;
  const colors = captionText || captionHighlight
    ? { ...tl.theme.colors, text: captionText ?? tl.theme.colors.text, highlight: captionHighlight ?? tl.theme.colors.highlight }
    : tl.theme.colors;
  const progress = clamp01((t - item.start) / Math.max(0.1, item.end - item.start));
  const renderStyle = Object.hasOwn(CAPTION_STYLES, style) ? CAPTION_STYLES[style] : CAPTION_STYLES.line;
  const presetInk = presetPlate && highlight ? { color: presetPlate.color, highlight } : undefined;
  const presentation = captionPresentationAt(item, t, item.style === "word-cards");
  const readingHighlight = tl.captions.readingHighlight !== false;
  const smartWrap = tl.captions.wrap === "smart";
  const room = width * deviceCaptionSlot(height, u, portrait).width - 2 * padX;
  const rows = smartWrap ? wrapCaption(presentation.text, room, fontSize, letterSpacing, item.externalCue !== undefined) : [{ text: presentation.text, start: 0 }];
  const rendered = source ? rows.map((row) => renderStyle({ item, t, progress, fadeIn, u, theme: { ...tl.theme, colors }, presetInk, presentation, row, readingHighlight })) : [];
  const content = rendered.length === 1 ? rendered[0].content : rendered.map(({ content }, i) => <div key={i}>{content}</div>);
  const { fontSize: translationSize, lineHeight: translationHeight, gap } = translationMetrics(u, portrait);
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        ...position.style,
        display: "flex",
        justifyContent: "center",
        opacity,
        pointerEvents: "none",
      }}
    >
      <div
        data-caption={item.scene}
        data-caption-preset={preset}
        data-qc-overlay=""
        lang={source ? bilingual?.sourceLanguage : bilingual?.translationLanguage}
        style={{
          maxWidth: position.maxWidth,
          boxSizing: "border-box",
          pointerEvents: tl.probe ? "auto" : undefined,
          fontSize,
          lineHeight,
          textAlign: "center",
          ...(item.externalCue !== undefined && { whiteSpace: "pre-wrap", overflowWrap: "anywhere" }),
          // A narrow portrait line wraps into even rows instead of leaving one or two characters alone on the last.
          ...(portrait && !smartWrap && ({ textWrap: "balance" } as React.CSSProperties)),
          color: colors.text,
          background: captionBg ? `linear-gradient(#0007, #0007), ${captionBg}` : "rgba(0,0,0,0.86)",
          fontWeight: 600,
          padding: `${padY}px ${padX}px`,
          borderRadius,
          textShadow,
          letterSpacing,
          ...rendered[0]?.plate,
          ...presetPlate,
        }}
      >
        {content}
        {translation && (
          <div lang={bilingual?.translationLanguage} dir="auto" style={{
            fontSize: translationSize, lineHeight: translationHeight, fontWeight: 500, color: "#fff",
            marginTop: source ? gap : undefined, overflowWrap: "anywhere",
            ...(item.externalCue !== undefined && { whiteSpace: "normal" }),
          }}>
            {translation.map((text, i) => <div key={i}>{text}</div>)}
          </div>
        )}
      </div>
    </div>
  );
};
