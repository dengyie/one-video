import React from "react";
import { colorAt, fitFont, textEms, useLayout, useRevealAt, useScene, useTheme, useTime, useTimeline, cueOr } from "../engine/context";
import { fmt, fmtCount } from "../engine/format";
import { Roll } from "../components/Roll";
import { clamp01, easeInOut, easeOut, lerp } from "../engine/motion";
import type { Format } from "../engine/types";
import { Card, useCardSurface } from "../components/Card";
import { Icon } from "../components/Icon";
import { Stage, Title } from "./Stage";
import { statCardColumns } from "../../../shared/safe-layout.mjs";
import { linePointTimes, lineProgress } from "../../../shared/line-reveal.mjs";
import { barRaceSwapDuration } from "../../../shared/bar-race.mjs";
import { placePortraitChartLabels, portraitBottomInset, portraitChartLayout, portraitChartText, portraitChartTicks } from "../../../shared/portrait.mjs";
import { resolveLabelFont } from "../../../shared/theme.mjs";

// Count-ups finish fast: the number should be readable while the voice is still saying it.
const COUNT = 0.8;

// Round axis ticks (1/2/2.5/5 × 10^n) covering [lo, hi].
export function niceTicks(lo: number, hi: number, target = 4): number[] {
  // A flat (or inverted) range has no step to find: open it up around the value.
  if (!(hi > lo)) {
    const v = Number.isFinite(lo) ? lo : 0, d = Math.max(1, Math.abs(v) * 0.1);
    lo = v - d; hi = v + d;
  }
  const raw = (hi - lo) / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1e-12, raw))));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  // Bounded: at large magnitudes a tiny step can stop advancing v in floating point.
  for (let v = Math.floor(lo / step) * step, k = 0; v <= hi + step * 1e-9 && k < 100; v += step, k++) out.push(Math.round(v / step) * step);
  if (out[out.length - 1] < hi) out.push(out[out.length - 1] + step);
  return out;
}

type StatCard = { value: number; from?: number; format?: Format; label: string; note?: string; color?: string; cue?: string; noteCue?: string; badge?: string; icon?: string };

export const StatCardsScene: React.FC<{ columns?: number; cards: StatCard[] }> = ({ columns, cards }) => {
  const theme = useTheme();
  const { ink, muted, onMedia } = useCardSurface();
  const labelFont = resolveLabelFont(theme.fonts);
  const { u, portrait, width, pad } = useLayout();
  const at = useRevealAt();
  const t = useTime();
  const { fps } = useTimeline();
  const scene = useScene();
  const cols = statCardColumns(cards.length, columns, portrait);
  const big = cards.length <= 2 ? 1.4 : cards.length <= 4 ? 1.15 : 0.8;
  const gap = (portrait ? 24 : 36) * u, inset = (portrait ? 24 : 40) * u;
  const available = width - 2 * pad;
  const gridWidth = !onMedia && cards.length <= 2 ? Math.min(available, cols * 610 * u + (cols - 1) * gap) : available;
  // One value size for every card, small enough that the longest stays inside its card.
  const room = (gridWidth - (cols - 1) * gap) / cols - 2 * inset;
  const valueSize = Math.min(...cards.map((c) => fitFont(fmtCount(c.value, c.value, c.format), room, 88 * u * big)));
  return (
    <Stage center>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap, width: gridWidth, alignSelf: "center" }}>
        {cards.map((c, i) => {
          const s = at(i, cards.length, c.cue);
          const o = easeOut((t - s) / 0.45);
          const v = lerp(c.from ?? 0, c.value, easeOut((t - s) / COUNT));
          const color = c.color ?? (i === 0 ? theme.colors.accent : colorAt(theme, i));
          // A note with its own cue comes in when the narration says it.
          const no = c.noteCue ? easeOut((t - Math.max(s, cueOr(scene, c.noteCue, s))) / 0.4) : 1;
          return (
            <Card key={i} o={o} accent={color} anchor={[`card${i + 1}`, c.cue].filter(Boolean).join(" ")} style={{
              textAlign: "left", padding: `${34 * u}px ${inset}px`, overflowWrap: "anywhere",
              ...(!onMedia && { isolation: "isolate", borderTopWidth: 7 * u }),
            }}>
              {!onMedia && <div aria-hidden style={{ position: "absolute", zIndex: -1, right: 0, bottom: 0,
                width: `${Math.min(58, 44 + cards.length * 2)}%`, height: "100%", borderBottomRightRadius: theme.radius * u, opacity: .18,
                background: `repeating-radial-gradient(circle at 90% 80%, transparent 0 ${18 * u}px, ${color} ${19 * u}px ${20 * u}px)`,
                maskImage: "radial-gradient(circle at 90% 80%, #000 0%, transparent 75%)" }} />}
              {(c.icon || c.badge) && <div style={{ display: "inline-flex", alignItems: "center", gap: 7 * u, color: ink ?? color,
                fontFamily: labelFont, fontWeight: 750, fontSize: 19 * u, borderRadius: 100 * u, border: `1px solid ${theme.colors.border}`,
                padding: `${4 * u}px ${10 * u}px`, marginBottom: 10 * u }}>
                {c.icon && <Icon name={c.icon} size={23 * u} />}
                {c.badge}
              </div>}
              <div style={{ fontFamily: labelFont, fontSize: 28 * u * Math.max(0.85, big * 0.9), color: muted, textWrap: "balance" }}>{c.label}</div>
              <div style={{ fontFamily: theme.fonts.number, fontSize: valueSize, fontWeight: 800, color: c.color ?? ink ?? color, marginTop: 10 * u, lineHeight: 1.05, whiteSpace: "nowrap" }}>
                {c.from === undefined && t - s < COUNT ? <Roll text={fmtCount(c.value, c.value, c.format)} p={easeOut((t - s) / COUNT)} was={easeOut((t - 1 / fps - s) / COUNT)} /> : fmtCount(v, c.value, c.format)}
              </div>
              {c.note && <div style={{ fontFamily: labelFont, fontSize: 22 * u, color: muted, marginTop: 12 * u, lineHeight: 1.4, opacity: no, transform: `translateY(${(1 - no) * 10 * u}px)` }}>{c.note}</div>}
            </Card>
          );
        })}
      </div>
    </Stage>
  );
};

type BarItem = { label: string; value: number; color?: string; highlight?: boolean; note?: string; cue?: string };

export const BarCompareScene: React.FC<{ title?: string; unit?: string; format?: Format; sort?: "none" | "desc" | "asc"; max?: number; items: BarItem[] }> = ({
  title, unit, format, sort = "desc", max, items,
}) => {
  const theme = useTheme();
  const labelFont = resolveLabelFont(theme.fonts);
  const { u, portrait } = useLayout();
  const at = useRevealAt();
  const t = useTime();
  const rows = sort === "none" ? items : [...items].sort((a, b) => (sort === "desc" ? b.value - a.value : a.value - b.value));
  // All-zero items (or max: 0) must not divide by zero: every bar then stays a sliver.
  const top = Math.max(1e-9, max ?? Math.max(...items.map((x) => Math.abs(x.value))));
  const anyHi = items.some((x) => x.highlight);
  const rowH = Math.min(portrait ? 110 : 90, (portrait ? 1100 : 640) / rows.length) * u;
  const labelW = (portrait ? 260 : 320) * u;
  const labelSize = Math.min(32, rowH / u * 0.42) * u;
  // A portrait frame is too narrow for a long label beside its bar: every label then sits above its bar, in full.
  const stacked = portrait && rows.some((r) => textEms(r.label) * labelSize + 22 * u > labelW);
  return (
    <Stage center>
      <Title text={title} />
      {unit && <div style={{ fontFamily: labelFont, fontSize: 22 * u, color: theme.colors.muted, marginTop: -14 * u, marginBottom: 20 * u }}>单位：{unit}</div>}
      <div style={{ display: "flex", flexDirection: "column" }}>
        {rows.map((r, i) => {
          const s = at(items.indexOf(r), items.length, r.cue);
          const p = easeOut((t - s) / 0.9);
          const color = r.color ?? (r.highlight ? theme.colors.accent : anyHi ? theme.colors.muted : colorAt(theme, items.indexOf(r)));
          const w = Math.max(0.004, Math.abs(r.value) / top) * p;
          return (
            <div key={r.label} data-anchor={[`bar${items.indexOf(r) + 1}`, r.cue].filter(Boolean).join(" ")} style={{ height: stacked ? rowH + labelSize * 1.3 : rowH, display: "flex", flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", justifyContent: "center", opacity: clamp01((t - s) / 0.3) }}>
              <div style={{ ...(stacked ? { textAlign: "left" } : { width: labelW, flex: "none", textAlign: "right", paddingRight: 22 * u }), fontFamily: labelFont, fontSize: labelSize, fontWeight: r.highlight ? 700 : 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {r.label}
              </div>
              <div style={{ flex: stacked ? "none" : 1, height: stacked ? rowH : undefined, display: "flex", alignItems: "center" }}>
                <div
                  style={{
                    width: `${w * 78}%`,
                    height: rowH * 0.62,
                    borderRadius: 8 * u,
                    background: `linear-gradient(90deg, ${color}88, ${color})`,
                    boxShadow: r.highlight ? `0 0 ${24 * u}px ${color}66` : "none",
                  }}
                />
                <div style={{ marginLeft: 16 * u, fontFamily: theme.fonts.number, fontSize: Math.min(30, rowH / u * 0.4) * u, fontWeight: 600, whiteSpace: "nowrap", color: r.highlight ? color : theme.colors.text }}>
                  {fmtCount(r.value * p, r.value, format)}
                  {r.note && <span style={{ fontFamily: labelFont, fontSize: 20 * u, color: theme.colors.muted, marginLeft: 12 * u }}>{r.note}</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Stage>
  );
};

type Series = { name: string; color?: string; group?: string; values: (number | null)[]; cue?: string };

// Bars re-rank smoothly while the period advances; each period gets an equal slice of the scene.
// Time (s) at which the race moves to each period: a cued period (periodCues[k]) arrives on its
// words and is an anchor; the rest are spread evenly between anchors, and the last period arrives
// at 72% of the scene (unless cued) so the final standings get a hold.
export function periodTimes(n: number, duration: number, cueAt: (k: number) => number | undefined): number[] {
  const endAt = Math.max(1.6, Math.min(duration * 0.72, duration - 1.5));
  const T: (number | undefined)[] = Array.from({ length: n }, (_, k) => cueAt(k));
  T[0] = T[0] ?? 0.6;
  T[n - 1] = T[n - 1] ?? Math.max(endAt, T[0] + 1);
  let a = 0;
  for (let k = 1; k < n; k++) {
    if (T[k] === undefined) continue;
    for (let j = a + 1; j < k; j++) T[j] = T[a]! + ((T[k]! - T[a]!) * (j - a)) / (k - a);
    a = k;
  }
  const out = T as number[];
  for (let k = 1; k < n; k++) out[k] = Math.max(out[k], out[k - 1] + 0.5);
  return out;
}

export const BarRaceScene: React.FC<{ title?: string; unit?: string; format?: Format; top?: number; periods: string[]; series: Series[]; groupColors?: Record<string, string>; periodCues?: (string | null)[]; maxSwapDuration?: number }> = ({
  title, unit, format, top = 10, periods, series, groupColors = {}, periodCues = [], maxSwapDuration,
}) => {
  const theme = useTheme();
  const scene = useScene();
  const { u, portrait, narrow, width, height, top: headerBottom, bottom, pad } = useLayout();
  const t = useTime();
  const T = periodTimes(periods.length, scene.duration, (k) => {
    const name = periodCues[k];
    return name ? scene.cues[name] : undefined;
  });
  // The swap into period i+1 starts at T[i+1].
  let seg = 0;
  while (seg < periods.length - 2 && t >= T[seg + 2]) seg++;
  const i = seg;
  const next = (i + 2 < periods.length ? T[i + 2] : scene.duration) - T[i + 1];
  // A short swap then a hold: crossing bars overlap, so keep the crossing brief and the ranking readable.
  const p = easeInOut(clamp01((t - T[i + 1]) / barRaceSwapDuration(next, maxSwapDuration)));
  const pos = i + p;
  const rankAt = (k: number) => {
    const order = series.map((s, idx) => ({ idx, v: s.values[k] ?? -Infinity })).sort((a, b) => b.v - a.v);
    const r: number[] = [];
    order.forEach((o, n) => (r[o.idx] = o.v === -Infinity ? series.length : n));
    return r;
  };
  const rA = rankAt(i), rB = rankAt(i + 1);
  const rows = series.map((s, idx) => {
    const a = s.values[i] ?? 0, b = s.values[i + 1] ?? 0;
    return { s, idx, value: lerp(a, b, p), rank: lerp(rA[idx], rB[idx], p) };
  });
  const max = Math.max(1e-9, ...rows.filter((r) => r.rank < top).map((r) => r.value));
  // Opening: bars rise from the last place up and their values count, the leader landing last
  // (~1.9 s), so a first period held while the narrator talks about it doesn't open on a still.
  const grow = (rank: number) => easeOut((t - 0.15 - Math.max(0, Math.min(top, series.length) - 1 - rank) * 0.15) / 0.7);
  // Fill what the Stage leaves after the title/unit lines, never the caption band.
  const stageH = height - (scene.header ? headerBottom + 20 * u : pad) - bottom;
  // 1:1 and 4:5 have no room beside the bars for the period label: it gets a strip below them.
  const strip = narrow && !portrait ? 120 * u : 0;
  // 9:16 hangs the period label 150u below the bars: keep it above the caption band too.
  const areaH = Math.min((portrait ? 1100 : 700) * u, stageH - (title ? 62 * u : 0) - (unit ? 30 * u : 0) - 16 * u - strip - (portrait ? 150 * u : 0));
  const rowH = areaH / top;
  const labelW = (portrait ? 250 : 300) * u;
  const current = periods[pos - i >= 0.5 ? i + 1 : i];
  const groups = [...new Set(series.map((s) => s.group).filter(Boolean))] as string[];
  const valueFont = Math.min(26, rowH / u * 0.4) * u;
  // On wide frames the period label sits in the chart's bottom-right corner. Rows beside it get
  // their bars shortened so the value text stops short of it; all bars share one scale so they
  // stay comparable, and each row counts by how much it overlaps the label so the scale eases.
  const barPct = (() => {
    const base = portrait ? 58 : 62;
    if (narrow) return base;
    const rowW = width - pad * 2;
    const periodFont = 150 * u;
    const legendW = groups.reduce((w, g) => w + (16 + 8 + 20) * u + textEms(g) * 22 * u, 0);
    const blockW = Math.max(...periods.map((p) => textEms(p) * periodFont), legendW) + 24 * u;
    const blockTop = areaH - 10 * u - periodFont - (groups.length ? 50 * u : 0);
    let pct = base;
    for (const r of rows) {
      if (r.rank >= top || r.value <= 0) continue;
      const w = clamp01((r.rank * rowH + rowH - blockTop) / rowH);
      if (w <= 0) continue;
      const room = rowW - blockW - labelW - 14 * u - textEms(fmt(r.value, format)) * valueFont;
      const fit = Math.max(20, (room / ((r.value / max) * rowW)) * 100);
      pct = Math.min(pct, lerp(base, Math.min(base, fit), w));
    }
    return pct;
  })();
  return (
    <Stage>
      <Title text={title} />
      {unit && <div style={{ fontSize: 22 * u, color: theme.colors.muted, marginTop: -14 * u }}>单位：{unit}</div>}
      <div style={{ position: "relative", height: areaH, marginTop: 16 * u }}>
        {rows.map((r) => {
          const color = r.s.color ?? (r.s.group && groupColors[r.s.group]) ?? colorAt(theme, r.idx);
          // A bar still waiting to grow shows no "0" beside it: its value fades in as the bar starts.
          const g = grow(r.rank), visible = clamp01(top - r.rank), value = r.value * g;
          // A cued bar is called out when the narration says it: it glows, its value lights up with a
          // short pop, and after ~2.4 s it settles back to a faint glow so later callouts stand out.
          const at = r.s.cue ? scene.cues[r.s.cue] : undefined;
          const on = at === undefined ? 0 : clamp01((t - at) / 0.4) * (1 - 0.7 * clamp01((t - at - 2.4) / 0.6));
          const pop = on > 0 && on < 1 ? Math.sin(on * Math.PI) : 0;
          return (
            <div key={r.s.name} style={{ position: "absolute", top: r.rank * rowH, left: 0, right: 0, height: rowH, display: "flex", alignItems: "center", opacity: visible }}>
              <div style={{ width: labelW, flex: "none", textAlign: "right", paddingRight: 18 * u, fontSize: Math.min(30, rowH / u * 0.45) * u, fontWeight: on > 0.5 ? 800 : 600, color: on > 0.5 ? color : undefined, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.s.name}</div>
              <div data-anchor={`bar${r.idx + 1}`} style={{ width: `${Math.max(0.5, (value / max) * barPct)}%`, height: rowH * 0.7, borderRadius: 6 * u, background: `linear-gradient(90deg, ${color}99, ${color})`, boxShadow: on ? `0 0 ${28 * u * on}px ${color}` : "none" }} />
              <div style={{ marginLeft: 14 * u, fontFamily: theme.fonts.number, fontSize: valueFont, color: on > 0.5 ? theme.colors.text : theme.colors.muted, fontWeight: on > 0.5 ? 700 : undefined, whiteSpace: "nowrap", opacity: clamp01(g * 5), transform: `scale(${1 + 0.25 * pop})`, transformOrigin: "left center" }}>{fmt(value, format)}</div>
            </div>
          );
        })}
        {/* Fixed name slots, so an overlay can mark "the leader" whoever it is at that moment. */}
        {Array.from({ length: Math.min(top, series.length) }, (_, k) => (
          <div key={`rank${k}`} data-anchor={`rank${k + 1}`} style={{ position: "absolute", top: k * rowH, left: 0, width: labelW, height: rowH }} />
        ))}
        <div style={strip
          ? { position: "absolute", left: 0, right: 0, top: areaH + 8 * u, display: "flex", flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "flex-end" }
          : { position: "absolute", right: 0, bottom: portrait ? -150 * u : 10 * u, textAlign: "right" }}>
          <div data-anchor="period" style={{ fontFamily: theme.fonts.number, fontSize: (strip ? 104 : portrait ? 120 : 150) * u, fontWeight: 800, lineHeight: 1, opacity: 0.9 }}>{current}</div>
          {groups.length > 0 && (
            <div style={{ display: "flex", gap: 20 * u, justifyContent: "flex-end", marginTop: 14 * u }}>
              {groups.map((g, k) => (
                <div key={g} style={{ display: "flex", alignItems: "center", gap: 8 * u, fontFamily: resolveLabelFont(theme.fonts), fontSize: 22 * u, color: theme.colors.muted }}>
                  <div style={{ width: 16 * u, height: 16 * u, borderRadius: 4 * u, background: groupColors[g] ?? colorAt(theme, k) }} />
                  {g}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Stage>
  );
};

type Point = [number | string, number | string];
// Anchor names of a line-chart point: series 1 is `point<k>` / `last`, series n is `s<n>-point<k>` / `s<n>-last`.
// Mirrors anchorNames in cli/lib/timeline/anchors.mjs.
export const pointAnchors = (si: number, k: number, n: number) => {
  const pre = si ? `s${si + 1}-` : "";
  return [`${pre}point${k + 1}`, ...(k === n - 1 ? [`${pre}last`] : [])];
};
// Axis labels that would touch are thinned left to right; the last label wins over its neighbour.
const spaced = <T extends readonly [number, string]>(labels: T[], X: (x: number) => number, ch: number) => {
  const sorted = [...labels].sort((a, b) => a[0] - b[0]);
  const fits = (a: T, b: T) => Math.abs(X(b[0]) - X(a[0])) >= ((a[1].length + b[1].length) / 2) * ch + ch;
  const kept: T[] = [];
  for (const l of sorted) {
    if (!kept.length || fits(kept[kept.length - 1], l)) kept.push(l);
    else if (l === sorted[sorted.length - 1]) { while (kept.length > 1 && !fits(kept[kept.length - 1], l)) kept.pop(); if (fits(kept[kept.length - 1], l)) kept.push(l); }
  }
  return kept;
};
type LineSeries = { name: string; color?: string; points: Point[] };
// A date-like label ("2024", "2024.12", "2024-12-31", "2025年3月", "2024Q3") as fractional years, else null.
export const dateValue = (x: string) => {
  const q = /^(\d{4})\s*Q([1-4])$/i.exec(x.trim());
  if (q) return Number(q[1]) + (Number(q[2]) - 1) / 4;
  const m = /^(\d{4})(?:年)?(?:[.\-/](\d{1,2})|(\d{1,2})月)?(?:[.\-/](\d{1,2})|(\d{1,2})日)?$/.exec(x.trim());
  if (!m) return null;
  const mo = Number(m[2] ?? m[3] ?? 1), d = Number(m[4] ?? m[5] ?? 1);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || (!(m[2] ?? m[3]) && (m[4] ?? m[5]))) return null;
  return Number(m[1]) + (mo - 1) / 12 + (d - 1) / 365;
};
type Annotation = { x: number | string; label: string; series?: number; cue?: string };

export const LineChartScene: React.FC<{ title?: string; xLabel?: string; yLabel?: string; format?: Format; yMin?: number; yMax?: number; series: LineSeries[]; annotations?: Annotation[]; drawCue?: string; pointCues?: (string | null)[]; xScale?: "auto" | "time" | "category" }> = ({
  title, xLabel, yLabel, format, yMin, yMax, series, annotations = [], drawCue, pointCues = [], xScale = "auto",
}) => {
  const theme = useTheme();
  const scene = useScene();
  const { u, width, height, pad, portrait, top: topY, bottom } = useLayout();
  const t = useTime();
  const categorical = series.some((s) => s.points.some((p) => typeof p[0] === "string"));
  const xs = categorical ? [...new Set(series.flatMap((s) => s.points.map((p) => String(p[0]))))] : [];
  // Date labels sit at their dates (12 months wide, 2 months narrow), so the slope reads true; "category" spaces them evenly.
  const timed = categorical && xScale !== "category" && xs.every((x) => dateValue(x) !== null) && new Set(xs.map(dateValue)).size === xs.length;
  const xVal = (x: number | string) => (timed ? dateValue(String(x))! : categorical ? xs.indexOf(String(x)) : Number(x));
  const allX = series.flatMap((s) => s.points.map((p) => xVal(p[0])));
  const allY = series.flatMap((s) => s.points.map((p) => Number(p[1])));
  const x0 = Math.min(...allX), x1 = Math.max(...allX);
  // Headroom above the top value, upward whatever its sign (×1.05 would pull a negative max down).
  const yTop = Math.max(...allY);
  const tickVals = niceTicks(yMin ?? Math.min(0, ...allY), yMax ?? yTop + Math.abs(yTop) * 0.05);
  const lo = yMin ?? tickVals[0], hi = yMax ?? tickVals[tickVals.length - 1];
  const yTicks = tickVals.filter((v) => v >= lo && v <= hi);
  const stageW = width - 2 * pad, stageTop = scene.header ? topY + 20 * u : pad;
  const portraitBottom = portraitBottomInset(height, bottom);
  const layout = portrait ? portraitChartLayout(stageW, height - stageTop - portraitBottom, u, title, yTicks.map((v) => fmt(v, format)), !!xLabel) : null;
  const W = layout?.plotWidth ?? width - pad * 2 - 120 * u;
  const H = layout?.plotHeight ?? height - stageTop - bottom - (title ? 80 : 20) * u - 70 * u;
  const X = (x: number) => ((x - x0) / Math.max(1e-9, x1 - x0)) * W;
  const Y = (y: number) => H - ((y - lo) / Math.max(1e-9, hi - lo)) * H;
  const lines = series.map((s) => s.points.map((p) => [X(xVal(p[0])), Y(Number(p[1]))]));
  const labels = categorical ? xs.map((x) => [xVal(x), x] as const) : [...new Set(allX)].map((x) => [x, String(x)] as const);
  const labelLeft = 4 * u - (layout?.left ?? 0), labelRight = labelLeft + stageW - 8 * u;
  const ticks = layout ? portraitChartTicks(labels.map(([x, label]) => ({ label, plotX: X(x) })), 24 * u, labelLeft, labelRight, 12 * u)
    : spaced(labels.filter((_, k, arr) => arr.length <= 12 || k % Math.ceil(arr.length / 12) === 0), X, 16 * u)
      .map(([x, label]) => ({ label, x: X(x), fontSize: 24 * u }));
  const drawStart = cueOr(scene, drawCue, 0.5);
  // With pointCues the line reaches point k when its cue resolves (one segment at a time, like the
  // narration reading the values out, travelling through most of the gap so the frame keeps moving);
  // otherwise it draws in one sweep from drawStart.
  const n = Math.max(...series.map((s) => s.points.length));
  const pointT = linePointTimes(scene, n, pointCues, drawStart);
  const pos = pointT ? lineProgress(pointT, t) : 0;
  const drawP = pointT ? pos / (n - 1) : easeInOut((t - drawStart) / Math.max(1.2, Math.min(4, scene.duration * 0.45)));
  // The big label sits on the last point reached; cued, that is the last value spoken (none before the first).
  const reached = pointT ? pointT.reduce((last, at, k) => t >= at ? k : last, -1) : Math.ceil(drawP * (n - 1));
  // Value labels get a dark outline under the fill so they stay legible over a bright backdrop (a rocket plume).
  const halo = { stroke: theme.colors.bg, strokeWidth: 8 * u, strokeLinejoin: "round" as const, paintOrder: "stroke" };
  const lastLabel = (s: LineSeries) => s.points[Math.max(0, Math.min(reached, s.points.length - 1))];
  const yLabelY = layout ? -layout.top + 20 * u : -4 * u;
  const showTip = pointT ? reached >= 0 : drawP > 0.02;
  const tips = series.map((s) => {
    const tip = lastLabel(s);
    return {
      tip, text: `${series.length > 1 ? `${s.name} ` : ""}${fmt(Number(tip[1]), format)}`,
      x: X(xVal(tip[0])), y: Y(Number(tip[1])), size: 48 * u,
    };
  });
  const notes = annotations.flatMap((a, k) => {
    const s = series[a.series ?? 0];
    const pt = s?.points.find((p) => String(p[0]) === String(a.x));
    if (!pt) return [];
    const at = cueOr(scene, a.cue, drawStart + 1 + k * 0.8);
    const o = easeOut((t - at) / 0.5);
    return [{ a, k, o, text: a.label, x: X(xVal(pt[0])), y: Y(Number(pt[1])), size: 24 * u, note: true }];
  });
  const placed = layout
    ? placePortraitChartLabels([...notes, ...tips], layout, u, 4 * u, labelRight, lines, yLabel ? yLabelY : undefined)
    : null;
  const legend = !!layout && !placed;
  const legendMarkers = new Map<string, { x: number; y: number; opacity: number; numbers: number[] }>();
  if (legend) for (const { x, y, k, o } of notes) {
    if (o <= 0) continue;
    const key = `${x},${y}`;
    const marker = legendMarkers.get(key);
    if (marker) {
      marker.numbers.push(k + 1);
      marker.opacity = Math.max(marker.opacity, o);
    } else {
      legendMarkers.set(key, { x, y, opacity: o, numbers: [k + 1] });
    }
  }
  const chartNotes = notes.flatMap(({ a, k, o, x, y }, i) => {
    const position = placed?.[i];
    const noteY = position?.y ?? y - 80 * u;
    const label = <text data-anchor={[`note${k + 1}`, a.cue].filter(Boolean).join(" ")} x={position?.x ?? x} y={noteY} textAnchor="middle" fontSize={position?.fontSize ?? 24 * u} fontWeight={600} fill={theme.colors.text} {...(position ? { ...halo, strokeWidth: 5 * u } : {})}>{a.label}</text>;
    const mark = (
      <g key={k} opacity={o}>
        <circle cx={x} cy={y} r={9 * u * o} fill={theme.colors.highlight} />
        {!legend && <line x1={x} x2={position?.x ?? x} y1={y - 14 * u} y2={noteY + 10 * u} stroke={theme.colors.highlight} strokeWidth={2 * u} />}
        {!layout && label}
      </g>
    );
    return [{ k, o, mark, label }];
  });
  return (
    <Stage style={layout ? { bottom: portraitBottom } : undefined}>
      {layout ? title && <div style={{ fontSize: 40 * u, fontWeight: 600, lineHeight: 1.3, minHeight: layout.titleHeight - 24 * u, marginBottom: 24 * u, opacity: 0.92, overflowWrap: "anywhere" }}>{title}</div>
        : <Title text={title} />}
      {legend && (
        <div style={{ flexShrink: 0, background: theme.colors.bg, color: theme.colors.text, padding: 12 * u, fontSize: 24 * u, lineHeight: 1.55, overflowWrap: "anywhere" }}>
          {tips.map(({ text }, si) => <div key={si} style={{ color: series[si].color ?? colorAt(theme, si), visibility: showTip ? "visible" : "hidden" }}>{text}</div>)}
          {notes.map(({ k, o, a, text }) => <div key={k} data-anchor={o > 0 ? [`note${k + 1}`, a.cue].filter(Boolean).join(" ") : undefined} style={{ opacity: o }}>{`${k + 1}. ${text}`}</div>)}
        </div>
      )}
      <svg width={layout ? stageW : W + 120 * u} height={layout?.svgHeight ?? H + 60 * u} viewBox={layout ? `0 0 ${stageW} ${layout.svgHeight}` : undefined}
        style={legend ? { flex: 1, minHeight: 0, overflow: "visible" } : { overflow: "visible" }}>
        <g transform={`translate(${layout?.left ?? 100 * u}, ${layout?.top ?? 10 * u})`}>
          {yTicks.map((v, k) => {
            return (
              <g key={k}>
                <line x1={0} x2={W} y1={Y(v)} y2={Y(v)} stroke={theme.colors.border} strokeDasharray={`${4 * u} ${6 * u}`} />
                <text x={-14 * u} y={Y(v) + 8 * u} textAnchor="end" fontSize={layout ? fitFont(fmt(v, format), layout.left - 18 * u, 24 * u) : 24 * u} fill={theme.colors.muted} fontFamily={theme.fonts.number}>{fmt(v, format)}</text>
              </g>
            );
          })}
          {ticks.map(({ x, label, fontSize }) => (
            <text key={label} x={x} y={H + 38 * u} textAnchor="middle" fontSize={fontSize} fill={theme.colors.muted} fontFamily={theme.fonts.number}>{label}</text>
          ))}
          {series.map((s, si) => {
            const color = s.color ?? colorAt(theme, si);
            const pts = lines[si];
            const d = pts.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
            let len = 0, upTo = 0;
            for (let k = 1; k < pts.length; k++) {
              const seg = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
              upTo += seg * clamp01(pos - (k - 1));
              len += seg;
            }
            // Dash length is in path length, not points: cued segments must end exactly on their point.
            const drawn = pointT ? upTo / Math.max(1e-9, len) : drawP;
            // The shaded area follows the pen: the drawn part of the polyline, closed down to the axis.
            const shown: number[][] = [pts[0]];
            for (let k = 1, left = drawn * len; k < pts.length && left > 0; k++) {
              const seg = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
              const f = Math.min(1, left / Math.max(1e-9, seg));
              shown.push([pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * f, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * f]);
              left -= seg;
            }
            const area = shown.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
            const { tip, text: tipText, x: tipX, y: tipY } = tips[si];
            const tipK = s.points.indexOf(tip);
            const annotated = new Set(annotations.filter((a) => (a.series ?? 0) === si).map((a) => String(a.x)));
            const tipPosition = placed?.[notes.length + si];
            const tipLabel = series.length === 1 && annotated.has(String(tip[0])) ? null : tipPosition;
            return (
              <g key={s.name}>
                {pts.map(([x, y], k) => (
                  <circle key={`a${k}`} data-anchor={pointAnchors(si, k, pts.length).join(" ")} cx={x} cy={y} r={10 * u} fill="none" />
                ))}
                {pts.map(([x, y], k) => {
                  const o = pointT ? Number(k <= reached) : clamp01((drawP * (pts.length - 1) - k + 0.15) / 0.3);
                  // Cued, the points still ahead wait as faint markers on a dashed preview of the path, so the axes
                  // show where the line is going instead of sitting empty until the narration gets there; their values stay hidden.
                  const ghost = pointT ? 0.45 : 0;
                  if (o <= 0 && !ghost) return null;
                  return (
                    <g key={k}>
                      <circle cx={x} cy={y} r={8 * u} fill={theme.colors.bg} stroke={color} strokeWidth={4 * u} opacity={Math.max(o, ghost)} />
                      {o > 0 && series.length === 1 && k !== tipK && !annotated.has(String(s.points[k][0])) && (
                        // The first point sits on the y axis: start its label there so it clears the tick labels.
                        <text x={k === 0 ? x - 8 * u : x} y={y - 24 * u} textAnchor={k === 0 ? "start" : "middle"} fontSize={28 * u} fontWeight={600} fill={theme.colors.text} fontFamily={theme.fonts.number} opacity={o} {...halo}>{fmt(Number(s.points[k][1]), format)}</text>
                      )}
                    </g>
                  );
                })}
                {pointT && <path d={d} fill="none" stroke={color} strokeWidth={3 * u} strokeDasharray={`${6 * u} ${10 * u}`} strokeLinecap="round" opacity={0.3} />}
                {shown.length > 1 && <path d={`${area} L${shown[shown.length - 1][0].toFixed(1)},${H} L${pts[0][0]},${H} Z`} fill={color} opacity={0.08} />}
                {/* The gap is twice the path so the next dash's round cap never shows as a dot at the far end. */}
                <path d={d} fill="none" stroke={color} strokeWidth={5 * u} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={`${len} ${len * 2}`} strokeDashoffset={len * (1 - drawn)} opacity={drawn > 0 ? 1 : 0} />
                {showTip && tipPosition && <line x1={tipX} y1={tipY} x2={Math.max(tipPosition.left, Math.min(tipPosition.left + tipPosition.width, tipX))} y2={tipPosition.y + 10 * u}
                  stroke={color} strokeWidth={2 * u} />}
                {showTip && (!layout || tipLabel) && (
                  // Near the right edge the label would run off the frame: right-align it above the point instead.
                  <text {...(tipLabel ? { x: tipLabel.x, y: tipPosition?.y ?? tipY - 34 * u, textAnchor: "middle" as const }
                    : tipX > W * 0.85 ? { x: tipX, y: tipY - 34 * u, textAnchor: "end" as const }
                    : { x: tipX + 16 * u, y: tipY - 18 * u })} fontSize={tipLabel?.fontSize ?? 48 * u} fontWeight={800} fill={color} fontFamily={theme.fonts.number} {...halo}>{tipText}</text>
                )}
              </g>
            );
          })}
          {chartNotes.map(({ mark }) => mark)}
          {[...legendMarkers].map(([key, { x, y, opacity, numbers }]) => {
            const text = numbers.join(", ");
            const marker = portraitChartText(text, x, 24 * u, 16 * u, W - 16 * u);
            return <text key={key} x={marker.x} y={y - 16 * u} textAnchor="middle" fontSize={marker.fontSize} fill={theme.colors.highlight} opacity={opacity} {...halo}>{text}</text>;
          })}
          {layout && !legend && chartNotes.map(({ k, o, label }) => <g key={k} opacity={o}>{label}</g>)}
          {yLabel && <text x={layout ? -layout.left + 4 * u : -90 * u} y={yLabelY} fontSize={layout ? fitFont(yLabel, stageW - 8 * u, 20 * u) : 20 * u} fill={theme.colors.muted}>{yLabel}</text>}
          {xLabel && <text x={W} y={H + 64 * u} textAnchor="end" fontSize={layout ? fitFont(xLabel, W, 20 * u) : 20 * u} fill={theme.colors.muted}>{xLabel}</text>}
        </g>
      </svg>
    </Stage>
  );
};

type Segment = { label: string; value: number; color?: string; cue?: string };

export const ShareScene: React.FC<{ title?: string; unit?: string; format?: Format; segments: Segment[]; total?: { label?: string; cue?: string } }> = ({ title, unit, format, segments, total: totalRow }) => {
  const theme = useTheme();
  const scene = useScene();
  const { u, portrait, narrow, height, top, bottom } = useLayout();
  const at = useRevealAt();
  const t = useTime();
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  // One precision for the whole chart: a decimal only when some slice is under 10%.
  const pctDecimals = segments.some((x) => x.value / total < 0.1) ? 1 : 0;
  const pct = (v: number) => `${((v / total) * 100).toFixed(pctDecimals)}%`;
  // Narrow frames stack the legend under the ring; a square one has to shrink the ring to fit it,
  // down to a readable minimum, after which the legend rows shrink instead (k scales them).
  const legendRows = (segments.length + (totalRow ? 1.4 : 0)) * 66 * u, room = height - top - bottom - 180 * u;
  const R = portrait ? 320 * u : narrow ? Math.max(140 * u, Math.min(300 * u, (room - legendRows) / 2)) : 300 * u, r = R * 0.62;
  const k = narrow && !portrait ? Math.max(0.5, Math.min(1, (room - 2 * R) / legendRows)) : 1;
  // The whole ring sweeps in (faint) as the scene opens, alongside the faint legend, so a first cue
  // seconds in doesn't leave the chart empty; each slice then lights up (and its legend row) on its own cue.
  const first = Math.min(...segments.map((s, i) => at(i, segments.length, s.cue)), ...(totalRow?.cue && scene.cues[totalRow.cue] !== undefined ? [scene.cues[totalRow.cue]] : []));
  const sweep = easeInOut((t - Math.min(first - 0.3, 0.2)) / 1.1) * Math.PI * 2;
  let acc = 0;
  const arcs = segments.map((s, i) => {
    const a0 = (acc / total) * Math.PI * 2;
    acc += s.value;
    const a1 = (acc / total) * Math.PI * 2;
    const p = easeOut((t - at(i, segments.length, s.cue)) / 0.5);
    return { s, i, a0: Math.min(a0, sweep), a1: Math.min(a1, sweep), p, color: s.color ?? colorAt(theme, i) };
  });
  const arc = (a0: number, a1: number) => {
    if (a1 - a0 < 1e-4) return "";
    // A full turn has start == end, which an SVG arc draws as nothing: two half-rings instead.
    if (a1 - a0 > Math.PI * 2 - 1e-4) return `M0,${-R} A${R},${R} 0 1 1 0,${R} A${R},${R} 0 1 1 0,${-R} M0,${-r} A${r},${r} 0 1 0 0,${r} A${r},${r} 0 1 0 0,${-r} Z`;
    const pt = (rad: number, a: number) => [rad * Math.sin(a), -rad * Math.cos(a)];
    const big = a1 - a0 > Math.PI ? 1 : 0;
    const [x0, y0] = pt(R, a0), [x1, y1] = pt(R, a1), [x2, y2] = pt(r, a1), [x3, y3] = pt(r, a0);
    return `M${x0},${y0} A${R},${R} 0 ${big} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${big} 0 ${x3},${y3} Z`;
  };
  const lead = arcs.reduce((m, a) => (a.s.value > m.s.value ? a : m), arcs[0]);
  // The centre text shrinks with a squeezed ring (square frames); the label goes when it won't fit the hole.
  const pctFont = Math.min(76 * u, 0.6 * R), showLabel = textEms(lead.s.label) * 26 * u <= 1.15 * r;
  // The whole the slices add up to, as the legend's headline: on its cue, else with the ring.
  const totalP = totalRow ? easeOut((t - cueOr(scene, totalRow.cue, first)) / 0.5) : 0;
  return (
    <Stage center>
      <Title text={title} />
      <div style={{ display: "flex", flexDirection: narrow ? "column" : "row", alignItems: "center", gap: (narrow && !portrait ? 36 : 80) * u, justifyContent: "center" }}>
        <svg data-anchor="ring" width={R * 2 + 20 * u} height={R * 2 + 20 * u} viewBox={`${-R - 10 * u} ${-R - 10 * u} ${R * 2 + 20 * u} ${R * 2 + 20 * u}`}>
          {arcs.map((a) => <path key={a.s.label} d={arc(a.a0, a.a1)} fill={a.color} opacity={0.3 + 0.7 * a.p} stroke={theme.colors.bg} strokeWidth={3 * u} />)}
          <text x={0} y={showLabel ? -6 * u : pctFont * 0.35} textAnchor="middle" fontSize={pctFont} fontWeight={800} fill={theme.colors.text} fontFamily={theme.fonts.number} opacity={lead.p}>
            {pct(lead.s.value)}
          </text>
          {showLabel && <text x={0} y={40 * u} textAnchor="middle" fontSize={26 * u} fill={theme.colors.muted} opacity={lead.p}>{lead.s.label}</text>}
        </svg>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 * u * k, minWidth: 420 * u }}>
          {totalRow && (
            <div data-anchor={["total", totalRow.cue && !segments.some((s) => s.cue === totalRow.cue) ? totalRow.cue : ""].filter(Boolean).join(" ")} style={{ display: "flex", alignItems: "baseline", gap: 18 * u, paddingBottom: 14 * u * k, borderBottom: `${2 * u}px solid ${theme.colors.muted}`, opacity: totalP, transform: `translateY(${(1 - totalP) * 12 * u}px)` }}>
              <div style={{ flex: 1, fontFamily: resolveLabelFont(theme.fonts), fontSize: 34 * u * k, color: theme.colors.muted }}>{totalRow.label ?? "合计"}</div>
              <div style={{ fontFamily: theme.fonts.number, fontSize: 64 * u * k, fontWeight: 800 }}>{fmt(total, format)}{unit ? ` ${unit}` : ""}</div>
            </div>
          )}
          {arcs.map((a) => (
            <div key={a.s.label} data-anchor={[`seg${a.i + 1}`, a.s.cue].filter(Boolean).join(" ")} style={{ display: "flex", alignItems: "center", gap: 18 * u, opacity: Math.max(0.3, a.p), transform: `translateX(${(1 - a.p) * 12 * u}px)` }}>
              <div style={{ width: 26 * u * k, height: 26 * u * k, borderRadius: 6 * u, background: a.color }} />
              <div style={{ flex: 1, fontFamily: resolveLabelFont(theme.fonts), fontSize: 38 * u * k }}>{a.s.label}</div>
              <div style={{ fontFamily: theme.fonts.number, fontSize: 40 * u * k, fontWeight: 700 }}>{pct(a.s.value)}</div>
              <div style={{ fontFamily: theme.fonts.number, fontSize: 28 * u * k, color: theme.colors.muted, minWidth: 160 * u, textAlign: "right" }}>
                {fmt(a.s.value, format)}{unit ? ` ${unit}` : ""}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Stage>
  );
};
