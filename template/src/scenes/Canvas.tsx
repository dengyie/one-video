import React from "react";
import { Img, staticFile, useVideoConfig } from "remotion";
import { fitFont, useLayout, useScene, useTheme, useTime, useTimeline } from "../engine/context";
import { clamp01, easeInOut, easeOut, easeOutBack, lerp } from "../engine/motion";
import { fmtCount } from "../engine/format";
import type { Format } from "../engine/types";
import { MotionBlur } from "../components/MotionBlur";
import { Roll } from "../components/Roll";
import { GameHud, type HudKind } from "../components/GameHud";
import { canvasItemUsesSurface, resolveCanvasBarColors, resolveCanvasItemInk, resolveSurface } from "../../../shared/theme.mjs";

// Infinite canvas: one world of items (in layout units, 1u = 1px at 1080 on the short edge) that a
// continuous camera flies across. Items enter, then morph — a stat card can become a bar, a dot can
// grow into a card — so the eye follows one object instead of reading a new slide.
// Times (`t`) are compiled from `at`/`cue`; a scene with `inherit` starts from the previous canvas.

type Kind = "stat" | "text" | "bar" | "dot" | "image" | HudKind;
type State = {
  type?: Kind; x?: number; y?: number; w?: number; h?: number; radius?: number; color?: string; opacity?: number;
  value?: number; max?: number; label?: string; text?: string; size?: number; asset?: string; format?: Format;
  ring?: boolean; sublabel?: string; plate?: boolean;
  entries?: string[]; locked?: boolean; scan?: boolean;
};
type Item = State & { id: string; t?: number; settled?: boolean; morph?: (State & { t?: number; dur?: number })[] };
type Focus = string | string[] | { x: number; y: number };
type Stop = { t?: number; focus?: Focus; zoom?: number; cut?: boolean; fly?: number };
type Link = { from: string; to: string; t?: number; color?: string; dashed?: boolean; arrow?: boolean; flow?: boolean };
type Cam = { x: number; y: number; zoom: number };

const NUM: (keyof State)[] = ["x", "y", "w", "h", "radius", "opacity", "value", "max", "size"];
const DEFAULTS: Record<Kind, Partial<State>> = {
  stat: { w: 520, h: 300 }, text: { w: 900, h: 140 }, bar: { w: 760, h: 120 }, dot: { w: 60, h: 60 }, image: { w: 640, h: 400 },
  "route-tree": { w: 640, h: 293 }, "comment-feed": { w: 640, h: 293 }, "progress-bar": { w: 640, h: 176 }, lock: { w: 640, h: 176 },
  "choice-card": { w: 640, h: 251 }, counter: { w: 640, h: 208 },
};

const hex = (c: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null;
};
function mixColor(a: string, b: string, p: number) {
  const x = hex(a), y = hex(b);
  if (!x || !y) return p < 0.5 ? a : b;
  return `rgb(${x.map((v, i) => Math.round(lerp(v, y[i], p))).join(",")})`;
}

const places = (v: number) => (Number.isInteger(v) ? 0 : Math.min(4, (String(v).split(".")[1] ?? "").length));
const decimalsOf = (it: Item) => Math.max(0, ...[it.value, ...(it.morph ?? []).map((m) => m.value)].filter((v): v is number => v !== undefined).map(places));

// Where the segment from p (centre of a w×h box) towards q leaves the box, plus a gap.
function edge(p: { x: number; y: number }, q: { x: number; y: number }, w: number, h: number, gap: number) {
  const dx = q.x - p.x, dy = q.y - p.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return p;
  const f = Math.min(dx ? w / 2 / Math.abs(dx) : Infinity, dy ? h / 2 / Math.abs(dy) : Infinity) + gap / len;
  return { x: p.x + dx * Math.min(0.5, f), y: p.y + dy * Math.min(0.5, f) };
}

// The item's state at time t: base, then each due morph blended in over its `dur`.
// `prev` is the content it is morphing away from, for the crossfade.
export function itemAt(it: Item, t: number): { s: State; prev: State | null; p: number } {
  const base = { ...DEFAULTS[it.type ?? "stat"], ...it } as State;
  let s: State = base, prev: State | null = null, p = 1;
  for (const m of it.morph ?? []) {
    const mt = m.t ?? 0;
    if (t < mt) break;
    const k = easeInOut(clamp01((t - mt) / (m.dur ?? 0.8)));
    const target = { ...s, ...(m.type && m.type !== s.type ? DEFAULTS[m.type] : {}), ...m } as State;
    const next: State = { ...target };
    for (const key of NUM) {
      const a = s[key] as number | undefined, b = target[key] as number | undefined;
      if (a !== undefined && b !== undefined) (next as any)[key] = lerp(a, b, k);
    }
    if (s.color && target.color) next.color = mixColor(s.color, target.color, k);
    prev = k < 1 ? s : null;
    p = k;
    s = next;
  }
  return { s, prev, p };
}

function focusOf(f: Focus | undefined, items: Item[], t: number, screen: { w: number; h: number }, zoom?: number): Cam {
  const boxes = (Array.isArray(f) ? f : typeof f === "string" ? [f] : [])
    .map((id) => items.find((it) => it.id === id))
    .filter((it): it is Item => Boolean(it))
    .map((it) => itemAt(it, t).s);
  if (!boxes.length) {
    const c = f && typeof f === "object" && !Array.isArray(f) ? f : { x: screen.w / 2, y: screen.h / 2 };
    return { x: c.x, y: c.y, zoom: zoom ?? 1 };
  }
  const x0 = Math.min(...boxes.map((b) => b.x! - b.w! / 2)), x1 = Math.max(...boxes.map((b) => b.x! + b.w! / 2));
  const y0 = Math.min(...boxes.map((b) => b.y! - b.h! / 2)), y1 = Math.max(...boxes.map((b) => b.y! + b.h! / 2));
  const fit = Math.min((screen.w * 0.62) / (x1 - x0), (screen.h * 0.62) / (y1 - y0));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom: zoom ?? Math.min(2.5, Math.max(0.35, fit)) };
}

// Camera along the path: cut = jump, otherwise fly in `fly` s with an easeInOut, pulling back
// (zoom dip) on long hops so the viewer sees where it is going.
export function cameraAt(path: Stop[], items: Item[], t: number, screen: { w: number; h: number }): Cam {
  let cam: Cam = { x: screen.w / 2, y: screen.h / 2, zoom: 1 };
  for (const [i, st] of path.entries()) {
    const st0 = st.t ?? 0;
    if (t < st0 && i > 0) break;
    // Track the target as it is when the move ends, so a morphing item lands centred.
    const to = focusOf(st.focus, items, st0 + (st.fly ?? 0.9), screen, st.zoom);
    if (st.cut || i === 0) { cam = to; continue; }
    const p = easeInOut(clamp01((t - st0) / Math.max(0.05, st.fly ?? 0.9)));
    const hop = Math.hypot(to.x - cam.x, to.y - cam.y) / Math.hypot(screen.w, screen.h);
    const dip = 1 - Math.min(0.45, hop * 0.6) * Math.sin(Math.PI * p);
    cam = {
      x: lerp(cam.x, to.x, p), y: lerp(cam.y, to.y, p),
      zoom: Math.exp(lerp(Math.log(cam.zoom), Math.log(to.zoom), p)) * dip,
    };
  }
  return cam;
}

// The backdrop behind a canvas drifts with the camera at `far` of its travel (and a breath of its
// zoom), overscaled so the shift never shows an edge: a flight reads as moving through a place.
export function canvasBackdrop(props: { items?: Item[]; path?: Stop[] }, t: number, width: number, height: number, u: number, far = 0.12): string {
  const screen = { w: width / u, h: height / u };
  const cam = cameraAt(props.path ?? [], props.items ?? [], t, screen);
  const s = 1.2 * Math.pow(cam.zoom, 0.12);
  const room = (v: number, size: number) => Math.max(-(s - 1) / 2 * size, Math.min((s - 1) / 2 * size, v));
  const dx = room(-(cam.x - screen.w / 2) * u * far, width), dy = room(-(cam.y - screen.h / 2) * u * far, height);
  return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${s.toFixed(4)})`;
}

// `roll`: a stat entering counts up on odometer reels to `full` (its settled value). `lay`: seconds
// since it entered; label and number arrive after the plate, staggered, instead of all at once.
const Content: React.FC<{ s: State; scale: number; theme: ReturnType<typeof useTheme>; t: number; enter: number; hudAge?: number; roll?: { p: number; was: number; full: number }; lay?: number }> = ({ s, scale, theme, t, enter, hudAge = t - enter, roll, lay }) => {
  const tl = useTimeline();
  const color = s.color ?? theme.colors.accent;
  const ink = resolveCanvasItemInk(theme.colors, s.type, s.color);
  const fs = (n: number) => n * scale;
  const pulse = .5 + .5 * Math.sin((t - enter) * 3);
  const ring = s.ring && <span aria-hidden style={{ position: "absolute", inset: fs(-9), pointerEvents: "none",
    border: `${Math.max(1, fs(2))}px solid ${color}`, borderRadius: s.type === "dot" ? "50%" : fs((s.radius ?? theme.radius) + 10),
    boxShadow: `0 0 0 ${fs(5 + 4 * pulse)}px color-mix(in srgb, ${color} 17%, transparent)`, opacity: .45 + .32 * pulse }} />;
  switch (s.type) {
    case "route-tree":
    case "comment-feed":
    case "progress-bar":
    case "lock":
    case "choice-card":
    case "counter":
      return <GameHud kind={s.type} state={s} age={hudAge} accent={color} font={theme.fonts.body} />;
    case "text": {
      const surface = resolveSurface(theme.colors, "card");
      const room = fs(Math.max(1, (s.w ?? DEFAULTS.text.w!) - 40));
      return <>
        {ring}
        <div style={{ textAlign: "center", maxWidth: s.plate || s.sublabel ? "100%" : undefined, ...(s.plate && {
          background: surface.background === "transparent" ? theme.colors.bgAlt : surface.background,
          border: `${Math.max(1, fs(2))}px solid ${theme.colors.border}`,
          borderRadius: fs(s.radius ?? theme.radius), padding: `${fs(10)}px ${fs(18)}px`,
        }) }}>
          <div style={{ fontSize: s.plate ? fitFont(s.text ?? "", room, fs(s.size ?? 88)) : fs(s.size ?? 88), fontWeight: 800,
            color: s.color ?? (s.plate ? surface.color : theme.colors.text), lineHeight: 1.1, whiteSpace: "pre-wrap" }}>{s.text}</div>
          {s.sublabel && <div style={{ fontSize: fitFont(s.sublabel, room, fs(27)), color: s.plate ? surface.muted : theme.colors.muted,
            marginTop: fs(6), lineHeight: 1.15 }}>{s.sublabel}</div>}
        </div>
      </>;
    }
    case "dot":
      return <>
        {ring}
        <div style={{ width: "100%", height: "100%", borderRadius: "50%", background: color, boxShadow: `0 0 ${fs(40)}px ${color}` }} />
        {s.sublabel && <div style={{ position: "absolute", top: `calc(100% + ${fs(s.ring ? 25 : 10)}px)`, maxWidth: fs(260), width: "max-content",
          textAlign: "center", color: theme.colors.text, fontSize: fs(23), fontWeight: 650 }}>{s.sublabel}</div>}
      </>;
    case "image": {
      const a = s.asset ? tl.assets[s.asset] : null;
      return a ? <Img src={staticFile(a.src)} style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: fs(s.radius ?? theme.radius) }} /> : null;
    }
    case "bar": {
      const fill = clamp01((s.value ?? 0) / (s.max || s.value || 1)) * easeOut((t - enter) / 0.9);
      const bar = resolveCanvasBarColors(theme.colors, ink.value);
      const defaultHeight = DEFAULTS.bar.h!;
      const compact = s.sublabel ? Math.min(1, (s.h ?? defaultHeight) / defaultHeight) : 1;
      const barSize = (n: number) => fs(n * compact);
      return (
        <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", gap: barSize(s.sublabel ? 6 : 10), padding: `0 ${fs(28)}px` }}>
          {ring}
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: barSize(30), color: ink.label }}>
            <span>{s.label}</span>
            <span style={{ fontFamily: theme.fonts.number, fontWeight: 800, color: ink.value }}>{fmtCount(s.value ?? 0, s.value ?? 0, s.format)}</span>
          </div>
          <div style={{ height: barSize(26), flexShrink: 0, borderRadius: barSize(13), background: bar.track, overflow: "hidden" }}>
            <div style={{ width: `${fill * 100}%`, height: "100%", background: bar.fill, borderRadius: fs(13) }} />
          </div>
          {s.sublabel && <div style={{ fontSize: fitFont(s.sublabel, fs(Math.max(1, (s.w ?? DEFAULTS.bar.w!) - 56)), barSize(26)),
            color: ink.label, lineHeight: 1.15 }}>{s.sublabel}</div>}
        </div>
      );
    }
    default: {
      const label = lay === undefined ? 1 : easeOut(clamp01((lay - 0.1) / 0.4));
      const num = lay === undefined ? 1 : easeOut(clamp01((lay - 0.18) / 0.45));
      return (
        <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: `0 ${fs(40)}px` }}>
          {ring}
          {s.label && <div style={{ fontSize: fs(30), color: ink.label, opacity: label, transform: label < 1 ? `translateX(${(-(1 - label) * 36 * scale).toFixed(1)}px)` : undefined }}>{s.label}</div>}
          <div style={{ fontFamily: theme.fonts.number, fontSize: fs(s.size ?? 110), fontWeight: 800, color: ink.value, lineHeight: 1.05, whiteSpace: "nowrap", opacity: Math.min(1, num * 1.6), transform: num < 1 ? `translateY(${((1 - num) * 0.35).toFixed(3)}em)` : undefined }}>
            {roll && roll.p < 1 ? <Roll text={fmtCount(roll.full, roll.full, s.format)} p={roll.p} was={roll.was} /> : fmtCount(s.value ?? 0, s.value ?? 0, s.format)}
          </div>
          {s.sublabel && <div style={{ fontSize: fitFont(s.sublabel, fs(Math.max(1, (s.w ?? DEFAULTS.stat.w!) - 80)), fs(26)),
            marginTop: fs(8), color: ink.label, opacity: label }}>{s.sublabel}</div>}
        </div>
      );
    }
  }
};

// The world's floor: a dot lattice that moves 1:1 with the camera, plus a sparser, dimmer one
// that travels at `far` of the speed, so even an empty stretch of the flight reads as depth.
const Floor: React.FC<{ cam: Cam; u: number; width: number; height: number; color: string; id: string }> = ({ cam, u, width, height, color, id }) => {
  const layers = [{ gap: 90, r: 2.2, o: 0.32, far: 1 }, { gap: 220, r: 3.2, o: 0.14, far: 0.35 }];
  return (
    <svg width={width} height={height} style={{ position: "absolute", inset: 0 }}>
      <defs>
        {layers.map((l, i) => {
          const k = Math.pow(cam.zoom, l.far) * u, g = l.gap * k;
          // Pattern origin sits where world (0,0) lands on screen, scaled down for the far layer.
          const ox = width / 2 - cam.x * l.far * k, oy = height / 2 - cam.y * l.far * k;
          return (
            <pattern key={i} id={`${id}-floor${i}`} width={g} height={g} patternUnits="userSpaceOnUse" x={ox % g} y={oy % g}>
              <circle cx={g / 2} cy={g / 2} r={Math.max(0.6, l.r * k)} fill={color} opacity={l.o} />
            </pattern>
          );
        })}
        <radialGradient id={`${id}-fade`} cx="50%" cy="50%" r="65%">
          <stop offset="0%" stopColor="#fff" stopOpacity={1} />
          <stop offset="100%" stopColor="#fff" stopOpacity={0} />
        </radialGradient>
        <mask id={`${id}-mask`}><rect width={width} height={height} fill={`url(#${id}-fade)`} /></mask>
      </defs>
      <g mask={`url(#${id}-mask)`}>
        {layers.map((_, i) => <rect key={i} width={width} height={height} fill={`url(#${id}-floor${i})`} />)}
      </g>
    </svg>
  );
};

export const CanvasScene: React.FC<{ items?: Item[]; path?: Stop[]; links?: Link[]; inherit?: boolean; floor?: boolean }> = ({ items = [], path = [], links = [], floor }) => {
  const theme = useTheme();
  const cardSurface = resolveSurface(theme.colors, "card");
  const scene = useScene();
  const { fps } = useVideoConfig();
  const { width, height, u } = useLayout();
  const t = useTime();
  const screen = { w: width / u, h: height / u };
  const cam = cameraAt(path, items, t, screen);
  const before = cameraAt(path, items, t - 1 / fps, screen);
  // In flight between stops: text the camera carries past the frame edge now is not a layout fault.
  const ahead = cameraAt(path, items, t + 0.1, screen);
  const flying = Math.abs(ahead.zoom - cam.zoom) > 0.002 * cam.zoom || Math.hypot(ahead.x - cam.x, ahead.y - cam.y) * cam.zoom > 1;
  const jumped = path.some((st, i) => i > 0 && st.cut && (st.t ?? 0) > t - 1 / fps && (st.t ?? 0) <= t);
  const k = cam.zoom * u;
  const toScreen = (x: number, y: number) => ({ x: (x - cam.x) * k + width / 2, y: (y - cam.y) * k + height / 2 });
  const vx = jumped ? 0 : (cam.x - before.x) * k, vy = jumped ? 0 : (cam.y - before.y) * k;
  const radial = jumped ? 0 : (Math.abs(cam.zoom - before.zoom) / cam.zoom) * Math.hypot(width, height) * 0.5;
  // Inertia: cards lean against the camera's travel (up to 9°) and straighten as it lands.
  const lean = (v: number) => Math.max(-9, Math.min(9, v * 0.18));
  const tilt = `perspective(${1600 * u}px) rotateY(${lean(vx).toFixed(2)}deg) rotateX(${lean(-vy).toFixed(2)}deg)`;

  // Counting: a stat counts from 0 when it enters; a morph's value change already interpolates.
  const shown = items.map((it) => {
    const enter = it.t ?? 0;
    const { s, prev, p } = itemAt(it, t);
    const e = it.settled ? 1 : clamp01((t - enter) / 0.5);
    const count = it.settled || (it.morph ?? []).some((m) => (m.t ?? 0) <= t) ? 1 : easeOut((t - enter) / 1.1);
    // Count up with the decimals of the values the item settles on, not the frame's float.
    const f = s.format ?? {};
    const format = f.decimals !== undefined || f.compact ? f : { ...f, decimals: decimalsOf(it) };
    const roll = s.value !== undefined && count < 1 ? { p: count, was: easeOut((t - 1 / fps - enter) / 1.1), full: s.value } : undefined;
    // Layered entry only for a fresh arrival, not one settled from a previous canvas or morphing.
    const lay = it.settled || count >= 1 ? undefined : t - enter;
    return { it, s: { ...s, value: s.value !== undefined ? s.value * count : undefined, format }, prev, p, e, enter, roll, lay };
  });
  const pos = new Map(shown.map((x) => [x.it.id, x]));

  return (
    <div data-moving={flying ? "1" : undefined} style={{ display: "contents" }}>
      <MotionBlur id={`${scene.id}-canvas`} vx={vx} vy={vy} radial={radial}>
        {(floor ?? !scene.backdrop) && <Floor cam={cam} u={u} width={width} height={height} color={theme.colors.muted} id={`${scene.id}-cv`.replace(/[^a-zA-Z0-9_-]/g, "_")} />}
        <svg width={width} height={height} style={{ position: "absolute", inset: 0 }}>
          {links.map((l, i) => {
            const a = pos.get(l.from), b = pos.get(l.to);
            if (!a || !b || t < (l.t ?? 0)) return null;
            const p = easeInOut((t - (l.t ?? 0)) / 0.7) * Math.min(a.e, b.e);
            const A0 = toScreen(a.s.x!, a.s.y!), B0 = toScreen(b.s.x!, b.s.y!);
            // Run edge to edge: trim each end to where it leaves its item's box.
            const A = edge(A0, B0, a.s.w! * k, a.s.h! * k, 10 * k), B = edge(B0, A0, b.s.w! * k, b.s.h! * k, 10 * k);
            const len = Math.hypot(B.x - A.x, B.y - A.y);
            const color = l.color ?? theme.colors.muted;
            const line = (
              <line key={i} x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke={color} strokeWidth={4 * k} strokeLinecap="round"
                strokeDasharray={l.dashed ? `${12 * k} ${12 * k}` : `${len} ${len}`} strokeDashoffset={l.dashed ? 0 : len * (1 - p)} opacity={l.dashed ? p : 0.8} />
            );
            if (!l.arrow && !l.flow) return line;
            if (len < 1e-6 || p <= 0) return null;
            const tip = l.dashed ? 1 : p;
            const angle = Math.atan2(B.y - A.y, B.x - A.x) * 180 / Math.PI;
            return <g key={i}>
              {line}
              {l.arrow && <path d="M-14-8 0 0-14 8-10 0Z" fill={color} opacity={p}
                transform={`translate(${lerp(A.x, B.x, tip)} ${lerp(A.y, B.y, tip)}) rotate(${angle}) scale(${Math.min(k, len * tip / 22)})`} />}
              {l.flow && [0, 1, 2].map((j) => {
                const d = ((t - (l.t ?? 0)) * .55 + j / 3) % 1;
                return <circle key={j} cx={lerp(A.x, B.x, d)} cy={lerp(A.y, B.y, d)} r={5.5 * k} fill={color}
                  stroke={theme.colors.bgAlt} strokeWidth={1.5 * k} opacity={p * clamp01(Math.min(d, tip - d) * 9)} />;
              })}
            </g>;
          })}
        </svg>
        {shown.map(({ it, s, prev, p, e, enter, roll, lay }) => {
          if (e <= 0) return null;
          const c = toScreen(s.x!, s.y!);
          const w = s.w! * k, h = s.h! * k;
          if (c.x + w / 2 < -width * 0.2 || c.x - w / 2 > width * 1.2 || c.y + h / 2 < -height * 0.2 || c.y - h / 2 > height * 1.2) return null;
          const pop = it.settled ? 1 : lerp(0.82, 1, easeOutBack(e));
          const boxed = canvasItemUsesSurface(s.type);
          const prevBoxed = prev && canvasItemUsesSurface(prev.type);
          const card = boxed || prevBoxed;
          const cardO = boxed ? (prev && !prevBoxed ? p : 1) : prevBoxed ? 1 - p : 0;
          const accent = s.color ?? theme.colors.accent;
          const hudAge = it.settled ? Infinity : t - enter;
          // The plate wipes open from its accent edge before the content lands on it.
          const wipe = lay === undefined ? 1 : easeOut(clamp01(lay / 0.4));
          return (
            <div key={it.id} data-anchor={it.id} style={{
              position: "absolute", left: c.x - w / 2, top: c.y - h / 2, width: w, height: h,
              transform: `${card ? tilt + " " : ""}scale(${pop})`, opacity: e * (s.opacity ?? 1),
            }}>
              {card && (
                <div style={{
                  position: "absolute", inset: 0, opacity: cardO, background: cardSurface.background, border: `${Math.max(1, 2 * k)}px solid ${theme.colors.border}`,
                  borderRadius: (s.radius ?? theme.radius) * k, boxShadow: `inset ${6 * k}px 0 0 ${accent}`,
                  clipPath: wipe < 1 ? `inset(0 ${((1 - wipe) * 100).toFixed(1)}% 0 0 round ${(s.radius ?? theme.radius) * k}px)` : undefined,
                }} />
              )}
              {prev && (
                <div style={{ position: "absolute", inset: 0, opacity: 1 - p, display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <Content s={{ ...prev, w: s.w, h: s.h }} scale={k} theme={theme} t={t} enter={enter} hudAge={hudAge} />
                </div>
              )}
              <div style={{ position: "absolute", inset: 0, opacity: prev ? p : 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <Content s={s} scale={k} theme={theme} t={t} enter={prev ? t - 0.9 * p : it.settled ? -99 : enter} hudAge={!prev || prev.type === s.type ? hudAge : undefined} roll={roll} lay={prev ? undefined : lay} />
              </div>
            </div>
          );
        })}
      </MotionBlur>
    </div>
  );
};
