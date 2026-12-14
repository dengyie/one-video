import React from "react";
import { colorAt, cueOr, fitFont, useLayout, useRevealAt, useScene, useTheme, useTime } from "../engine/context";
import { fmtCount } from "../engine/format";
import { clamp01, easeOut, lerp } from "../engine/motion";
import type { Format } from "../engine/types";
import { Card, useCardSurface } from "../components/Card";
import { CollageMedia } from "../components/Collage";
import { Credit, MediaFill, type Motion } from "../components/Media";
import { Img, staticFile } from "remotion";
import { useTimeline } from "../engine/context";
import { Stage, Title } from "./Stage";
import { resolveLabelFont, resolveSurface } from "../../../shared/theme.mjs";
import { mediaFitForAspect } from "../../../shared/portrait.mjs";

type Event = { date: string; title: string; note?: string; highlight?: boolean; cue?: string };

export const TimelineScene: React.FC<{ title?: string; events: Event[] }> = ({ title, events }) => {
  const theme = useTheme();
  const { u, portrait, height, top, bottom, pad } = useLayout();
  const scene = useScene();
  const at = useRevealAt();
  const t = useTime();
  const starts = events.map((e, i) => at(i, events.length, e.cue));
  const reached = starts.filter((s) => t >= s).length;
  const lineP = events.length <= 1 ? 1 : clamp01(lerp(Math.max(0, reached - 1), reached, easeOut((t - (starts[Math.max(0, reached - 1)] ?? 0)) / 0.6)) / (events.length - 1));
  const dot = (e: Event, on: boolean) => ({
    width: (e.highlight ? 30 : 22) * u, height: (e.highlight ? 30 : 22) * u, borderRadius: "50%", flex: "none" as const,
    background: on ? (e.highlight ? theme.colors.highlight : theme.colors.accent) : theme.colors.surface,
    border: `${3 * u}px solid ${on ? theme.colors.bg : theme.colors.border}`, boxShadow: on && e.highlight ? `0 0 ${24 * u}px ${theme.colors.highlight}` : "none",
  });
  if (portrait) {
    // 8–10 stacked events outgrow the Stage: shrink the rows (~95u each, ~40u more with a note,
    // 40u apart, 10% slack for wrapped titles) until the list fits above the captions.
    const room = height - (scene.header ? top + 20 * u : pad) - bottom - (title ? 72 * u : 0);
    const need = events.reduce((h, e) => h + (95 + (e.note ? 40 : 0)) * u, 0) * 1.1 + Math.max(0, events.length - 1) * 40 * u;
    const k = Math.min(1, room / need);
    return (
      <Stage center>
        <Title text={title} />
        <div style={{ position: "relative", paddingLeft: 56 * u, display: "flex", flexDirection: "column", gap: 40 * u * k }}>
          <div style={{ position: "absolute", left: 14 * u, top: 10 * u, bottom: 10 * u, width: 4 * u, background: theme.colors.border }} />
          <div style={{ position: "absolute", left: 14 * u, top: 10 * u, height: `calc(${lineP * 100}% - ${20 * u * lineP}px)`, width: 4 * u, background: theme.colors.accent }} />
          {events.map((e, i) => {
            const o = easeOut((t - starts[i]) / 0.5);
            return (
              <div key={i} style={{ position: "relative", opacity: Math.max(0.2, o), transform: `translateX(${(1 - o) * 30 * u}px)` }}>
                <div style={{ position: "absolute", left: -54 * u, top: 8 * u * k, ...dot(e, o > 0.5) }} />
                <div style={{ fontFamily: theme.fonts.number, fontSize: 34 * u * k, fontWeight: 700, color: e.highlight ? theme.colors.highlight : theme.colors.accent }}>{e.date}</div>
                <div style={{ fontSize: 42 * u * k, fontWeight: 700, marginTop: 4 * u * k }}>{e.title}</div>
                {e.note && <div style={{ fontSize: 28 * u * k, color: theme.colors.muted, marginTop: 6 * u * k }}>{e.note}</div>}
              </div>
            );
          })}
        </div>
      </Stage>
    );
  }
  return (
    <Stage center>
      <Title text={title} />
      <div style={{ position: "relative", marginTop: 40 * u }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 120 * u, height: 4 * u, background: theme.colors.border }} />
        <div style={{ position: "absolute", left: 0, width: `${(lineP * (events.length - 1) / events.length + 0.5 / events.length) * 100}%`, top: 120 * u, height: 4 * u, background: theme.colors.accent }} />
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${events.length}, 1fr)` }}>
          {events.map((e, i) => {
            const o = easeOut((t - starts[i]) / 0.5);
            return (
              <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", padding: `0 ${10 * u}px`, opacity: Math.max(0.18, o) }}>
                <div style={{ height: 122 * u - ((e.highlight ? 30 : 22) * u) / 2, display: "flex", alignItems: "flex-end", fontFamily: theme.fonts.number, fontSize: (events.length > 6 ? 28 : 36) * u, fontWeight: 700, color: e.highlight ? theme.colors.highlight : theme.colors.accent, paddingBottom: 14 * u }}>{e.date}</div>
                <div style={{ ...dot(e, o > 0.5), boxSizing: "border-box" }} />
                <div style={{ fontSize: (events.length > 6 ? 26 : 32) * u, fontWeight: 700, marginTop: (e.highlight ? 18 : 22) * u, transform: `translateY(${(1 - o) * 20 * u}px)`, lineHeight: 1.3 }}>{e.title}</div>
                {e.note && <div style={{ fontSize: 22 * u, color: theme.colors.muted, marginTop: 10 * u, lineHeight: 1.4 }}>{e.note}</div>}
              </div>
            );
          })}
        </div>
      </div>
    </Stage>
  );
};

export const MediaScene: React.FC<{ asset: string; caption?: string; title?: string; subtitle?: string; motion?: Motion; fit?: "cover" | "contain"; portraitFit?: "cover" | "contain"; dim?: number; startFrom?: number; muted?: boolean; grade?: React.ComponentProps<typeof MediaFill>["grade"]; collage?: boolean }> = ({
  asset, caption, title, subtitle, motion, fit, portraitFit, dim, startFrom, muted, grade, collage,
}) => {
  const theme = useTheme();
  const note = resolveSurface(theme.colors, "mediaNote");
  const { aspect } = useTimeline();
  const { u, pad, portrait, bottom } = useLayout();
  const o = easeOut((useTime() - 0.4) / 0.7);
  const framedFit = mediaFitForAspect(aspect, fit, portraitFit);
  return (
    <>
      {collage
        ? <CollageMedia><MediaFill asset={asset} motion={motion ?? (framedFit === "contain" ? "none" : "in")} fit={framedFit ?? "cover"} dim={dim ?? 0} startFrom={startFrom} muted={muted} grade={grade} /></CollageMedia>
        : <MediaFill asset={asset} motion={motion ?? (aspect === "9:16" && framedFit === "contain" ? "none" : undefined)} fit={framedFit} dim={dim ?? (title ? 0.5 : 0.25)} startFrom={startFrom} muted={muted} grade={grade} />}
      <Credit asset={asset} />
      {(title || subtitle || caption) && (
        <div style={{ position: "absolute", left: pad, right: pad, bottom: bottom + 20 * u, opacity: o, transform: `translateY(${(1 - o) * 24 * u}px)` }}>
          {title && <div style={{ fontSize: (portrait ? 72 : 76) * u, fontWeight: 800, ...(collage ? { display: "table", padding: `${6 * u}px ${20 * u}px`, borderRadius: 16 * u, background: theme.colors.surface, transform: "rotate(-2deg)" } : { textShadow: "0 4px 16px rgba(0,0,0,0.6)" }) }}>{title}</div>}
          {subtitle && <div style={{ fontSize: 34 * u, color: theme.colors.text, opacity: 0.85, marginTop: 10 * u, textShadow: "0 2px 8px rgba(0,0,0,0.7)" }}>{subtitle}</div>}
          {caption && (
            <div style={{ display: "inline-block", marginTop: 18 * u, fontFamily: resolveLabelFont(theme.fonts), fontSize: 24 * u, padding: `${6 * u}px ${14 * u}px`, borderLeft: `${4 * u}px solid ${theme.colors.accent}`, background: note.background, color: note.color }}>{caption}</div>
          )}
        </div>
      )}
    </>
  );
};

type Side = { title: string; subtitle?: string; value?: number; format?: Format; items?: string[]; itemCues?: (string | null)[]; color?: string; asset?: string; cue?: string };

const CompareSide: React.FC<{ side: Side; at: number; color: string; valueSize: number; anchor: string }> = ({ side, at, color, valueSize, anchor }) => {
  const theme = useTheme();
  const { ink, muted } = useCardSurface();
  const tl = useTimeline();
  const { u } = useLayout();
  const t = useTime();
  const scene = useScene();
  const o = easeOut((t - at) / 0.45);
  const a = side.asset ? tl.assets[side.asset] : null;
  return (
    <Card o={o} accent={color} anchor={anchor} style={{ flex: 1, display: "flex", flexDirection: "column", gap: 16 * u, padding: `${40 * u}px ${44 * u}px` }}>
      {a && a.kind === "image" && <Img src={staticFile(a.src)} style={{ width: "100%", height: 220 * u, objectFit: "cover", borderRadius: 10 * u }} />}
      <div style={{ fontSize: 50 * u, fontWeight: 800, color: side.color ?? ink ?? color }}>{side.title}</div>
      {side.subtitle && <div style={{ fontFamily: resolveLabelFont(theme.fonts), fontSize: 30 * u, color: muted }}>{side.subtitle}</div>}
      {side.value !== undefined && (
        <div data-anchor={`${anchor}-value`} style={{ fontFamily: theme.fonts.number, fontSize: valueSize, fontWeight: 800, lineHeight: 1.05, whiteSpace: "nowrap", alignSelf: "flex-start" }}>{fmtCount(side.value * easeOut((t - at - 0.1) / 0.8), side.value, side.format)}</div>
      )}
      {(side.items ?? []).map((it, i) => {
        // An item with its own cue comes in when the narration says it, else on the side's stagger.
        const s = at + 0.5 + i * 0.35;
        const io = easeOut((t - Math.max(s, cueOr(scene, side.itemCues?.[i] ?? undefined, s))) / 0.4);
        return (
          <div key={i} style={{ fontSize: 32 * u, display: "flex", gap: 14 * u, opacity: io, transform: side.itemCues?.[i] ? `translateY(${(1 - io) * 12 * u}px)` : undefined }}>
            <span style={{ color }}>●</span>
            <span>{it}</span>
          </div>
        );
      })}
    </Card>
  );
};

export const CompareScene: React.FC<{ title?: string; vs?: string; left: Side; right: Side }> = ({ title, vs = "VS", left, right }) => {
  const theme = useTheme();
  const { u, portrait, width, pad } = useLayout();
  const at = useRevealAt();
  const t = useTime();
  // Each side comes in on its own cue (when the narration reaches it), else on the default stagger.
  const a0 = at(0, 2, left.cue), a1 = at(1, 2, right.cue);
  // Both values at one size that keeps the longer on one line in its card (1:1 / 4:5 cards are narrow).
  const room = portrait ? width - 2 * pad - 88 * u : (width - 2 * pad - 80 * u - [...vs].length * 40 * u) / 2 - 88 * u;
  const valueSize = Math.min(...[left, right].map((s) => (s.value === undefined ? 112 * u : fitFont(fmtCount(s.value, s.value, s.format), room, 112 * u))));
  return (
    <Stage center>
      <Title text={title} />
      <div style={{ display: "flex", flexDirection: portrait ? "column" : "row", gap: 40 * u, alignItems: "stretch" }}>
        <CompareSide side={left} at={a0} color={left.color ?? colorAt(theme, 0)} valueSize={valueSize} anchor="left" />
        <div style={{ alignSelf: "center", fontFamily: theme.fonts.number, fontSize: 56 * u, fontWeight: 900, color: theme.colors.muted, opacity: easeOut((t - a1 + 0.3) / 0.4) }}>{vs}</div>
        <CompareSide side={right} at={a1} color={right.color ?? colorAt(theme, 1)} valueSize={valueSize} anchor="right" />
      </div>
    </Stage>
  );
};
