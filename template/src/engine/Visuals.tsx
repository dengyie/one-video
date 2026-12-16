import React, { useRef } from "react";
import { AbsoluteFill, Freeze, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { noise2D } from "@remotion/noise";
import type { Camera, Direction, Focus, Scene, Theme, Transition } from "./types";
import { SceneContext, useLayout, useTimeline } from "./context";
import { clamp01, easeInOut } from "./motion";
import { cutBetween, farther, viewAt, viewTransform, viewVelocity } from "./camera";
import { MotionBlur } from "../components/MotionBlur";
import { Backdrop } from "../components/Backdrop";
import { CollageBackdrop } from "../components/Collage";
import { Actors } from "../components/Actors";
import { SceneEffects } from "../components/SceneEffects";
import { LayerStack } from "./LayerStack";
import { Credit, MediaFill } from "../components/Media";
import { Header } from "../components/Header";
import { ChapterCard } from "../components/ChapterCard";
import { isFrameLowerThird, Overlays } from "../components/Overlay";
import { SCENES, SCENE_BACKDROPS } from "../scenes";
import { canvasBackdrop } from "../scenes/Canvas";
import { closingFade, dipOpacity, throughScale, transitionProgress, whipBlur, wipeMask, zoomScale } from "../../../shared/transition.mjs";
import { backdropMediaMotion, backgroundDepth, backgroundMotion } from "../../../shared/background-motion.mjs";

// Unit vector the incoming scene travels along: "left" means it enters from the right.
const DIR: Record<Direction, [number, number]> = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1] };

// Clock-wipe polygon: a pie slice from 12 o'clock sweeping clockwise to p·360°.
function clockPolygon(p: number): string {
  const pts = ["50% 50%", "50% -100%"];
  const steps = Math.max(2, Math.ceil(p * 48));
  for (let i = 1; i <= steps; i++) {
    const a = (i / steps) * p * Math.PI * 2;
    pts.push(`${50 + 150 * Math.sin(a)}% ${50 - 150 * Math.cos(a)}%`);
  }
  return `polygon(${pts.join(", ")})`;
}

type Look = { style: React.CSSProperties; whip?: number };

// One side of a boundary. `p` runs 0→1 across the overlap for both sides; the incoming scene is
// drawn on top, so an outgoing side only has to move or fade when the incoming one doesn't cover it.
function presentation(type: Transition, side: "in" | "out", p: number, dir: Direction, w: number, h: number, covered: boolean): Look {
  const [dx, dy] = DIR[dir] ?? DIR.left;
  const fadeOut = covered ? 1 : 1 - p;
  const inS = side === "in";
  switch (type) {
    case "cut": return { style: {} };
    case "fade": return { style: { opacity: inS ? p : fadeOut } };
    case "slide": {
      const k = inS ? 1 - p : -p;
      return { style: { opacity: inS ? p : 1 - p, transform: `translate(${k * dx * w * 0.06}px, ${k * dy * h * 0.06}px)` } };
    }
    case "push":
    case "whip": {
      const k = inS ? 1 - p : -p;
      const look: Look = { style: { transform: `translate(${k * dx * w}px, ${k * dy * h}px)` } };
      if (type === "whip") look.whip = p;
      return look;
    }
    case "zoom": return { style: { opacity: inS ? p : 1, transform: `scale(${zoomScale(side, p)})` } };
    case "punch": return { style: inS ? { opacity: Math.min(1, p * 1.6), transform: `scale(${0.85 + 0.15 * p})` } : { opacity: 1 - p, transform: `scale(${1 + 0.3 * p})` } };
    case "iris": return { style: inS ? { clipPath: `circle(${p * 72}% at 50% 50%)` } : { opacity: fadeOut } };
    case "clock": return { style: inS ? { clipPath: p >= 1 ? undefined : clockPolygon(p) } : { opacity: fadeOut } };
    case "wipe": return { style: { clipPath: wipeMask(side, p, dx, dy, dy === 0 ? w : h) } };
    // Through: the camera dives into the outgoing frame's centre (where the shot track has put
    // the subject) until it blurs into the next scene, which settles back from an overshoot. The
    // next scene only shows from p 0.3, so the dive has read (≈1.5×) before it is covered.
    case "through": return { style: inS
      ? { opacity: clamp01((p - 0.3) / 0.4), transform: `scale(${throughScale(side, p)})` }
      : { opacity: covered ? 1 : 1 - clamp01((p - 0.6) / 0.4), transform: `scale(${throughScale(side, p)})`, filter: `blur(${(p * p * 0.012 * w).toFixed(1)}px)` } };
    case "dip": return { style: {} };
    default: return { style: { opacity: inS ? p : fadeOut } };
  }
}

// Slow camera on the scene's foreground; the backdrop keeps its own Ken Burns, so the two layers
// drift apart and read as depth. `k` is scene progress 0→1.
function cameraTransform(cam: Camera, k: number, t: number, w: number, seed: string): string {
  const a = cam.amount ?? 1;
  const e = easeInOut(k);
  switch (cam.move) {
    case "static": return "";
    case "push": return `scale(${1 + 0.06 * a * e})`;
    case "pull": return `scale(${1 + 0.06 * a * (1 - e)})`;
    case "pan-left": return `translateX(${(0.5 - e) * 0.04 * a * w}px) scale(${1 + 0.02 * a})`;
    case "pan-right": return `translateX(${(e - 0.5) * 0.04 * a * w}px) scale(${1 + 0.02 * a})`;
    case "rise": return `translateY(${(0.5 - e) * 0.03 * a * w}px) scale(${1 + 0.02 * a})`;
    case "handheld": {
      const x = noise2D(seed + "x", t * 0.6, 0) * 0.006 * a * w;
      const y = noise2D(seed + "y", t * 0.6, 0) * 0.006 * a * w;
      const r = noise2D(seed + "r", t * 0.4, 0) * 0.35 * a;
      return `translate(${x}px, ${y}px) rotate(${r}deg) scale(${1 + 0.015 * a})`;
    }
    default: return `scale(${1 + 0.018 * a * e}) translateX(${(e - 0.5) * 0.008 * a * w}px)`;
  }
}

// Shape and motion transitions only read when the moving layer is solid; a scene without a photo
// carries its own copy of the style background while one of these runs.
const SOLID: Transition[] = ["push", "whip", "iris", "clock", "wipe", "through", "zoom"];

// Screen point a through transition dives at: the outgoing subject filmed through that scene's
// shot track at time t (the backdrop layer through its weaker copy), as a CSS transform-origin.
function throughOrigin(f: Focus | undefined, scene: Scene, t: number): string | undefined {
  if (!f) return undefined;
  let { x, y } = f;
  if (f.layer === "backdrop" && scene.layers) {
    const motion = backgroundMotion(backgroundDepth(scene.layers.background?.depth), t, scene.duration);
    x = 0.5 + (x - 0.5) * motion.zoom + motion.x;
    y = 0.5 + (y - 0.5) * motion.zoom;
  } else if (f.layer !== "screen") {
    const v0 = viewAt(scene.shots, t);
    const v = f.layer === "backdrop" ? farther(v0, 0.55) : v0;
    x = 0.5 + v.zoom * (x - v.x);
    y = 0.5 + v.zoom * (y - v.y);
  }
  return `${(clamp01(x) * 100).toFixed(1)}% ${(clamp01(y) * 100).toFixed(1)}%`;
}

const SceneFrame: React.FC<{ scene: Scene; length: number; children: React.ReactNode; content: React.ReactNode; header: React.ReactNode; base: React.ReactNode }> = ({ scene, length, children, content, header, base }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const { u } = useLayout();
  const tl = useTimeline();
  const frameLabelsRoot = useRef<HTMLDivElement>(null);
  const tin = scene.transitionIn;
  const tout = scene.transitionOut;
  let look: Look = { style: {} };
  let active: Transition | null = null;
  let progress = 0;
  let dipHidden = false;
  let out = false;
  const incoming = tin && tin.frames > 0 && frame < tin.frames ? tin : null;
  const opening = incoming?.type === "fade" && scene === tl.scenes[0] ? incoming : null;
  if ((!incoming || opening) && tout && tout.frames > 0 && frame >= length - tout.frames) {
    active = tout.type;
    out = true;
    const local = frame - (length - tout.frames);
    if (tout.type === "dip") dipHidden = local >= tout.frames - tout.tail;
    else if (tout.type !== "fade" || scene !== tl.scenes.at(-1)) {
      progress = transitionProgress(local, tout.frames, tout.easing);
      look = presentation(tout.type, "out", progress, tout.direction, width, height, tout.nextOpaque);
    }
  } else if (incoming) {
    active = incoming.type;
    if (incoming.type === "dip") dipHidden = frame <= incoming.lead;
    else {
      progress = transitionProgress(frame, incoming.frames, incoming.easing);
      look = presentation(incoming.type, "in", progress, incoming.direction, width, height, false);
    }
  }
  const solid = !scene.opaque && active !== null && SOLID.includes(active);
  const solidCrossfade = active === "fade" && (out ? tout : tin)?.solidCrossfade;
  const t = (frame - (tin?.lead ?? 0)) / fps;
  if (active === "through") {
    const prev = out ? scene : tl.scenes[tl.scenes.findIndex((s) => s.id === scene.id) - 1];
    const f = out ? tout?.focus : tin?.focus;
    // The incoming side surfaces from the same screen point, read on the outgoing scene's clock.
    const origin = prev && throughOrigin(f, prev, out ? t : (frame - (tin?.lead ?? 0) + scene.from - prev.from) / fps);
    if (origin) look = { ...look, style: { ...look.style, transformOrigin: origin } };
  }
  const cam = cameraTransform(scene.camera ?? { move: "drift" }, clamp01(t / Math.max(0.1, scene.duration)), t, width, scene.id);
  // Shot track: the foreground is filmed through the current framing, the backdrop through a
  // weaker one, and a move between framings smears by its per-frame travel.
  const shots = scene.shots?.length ? scene.shots : undefined;
  const view = viewAt(shots, t);
  const vel = shots && !cutBetween(shots, t - 1 / fps, t) ? viewVelocity(viewAt(shots, t - 1 / fps), view, width, height) : { vx: 0, vy: 0, radial: 0 };
  const filterId = `whip-${scene.id}`;
  let style: React.CSSProperties = { ...look.style };
  let foregroundMotion: React.CSSProperties | undefined;
  let backdropMotion: React.CSSProperties | undefined;
  const drill = active === "through" && (out ? tout : tin)?.intent === "evidence-drill";
  const holdLabels = out && drill && scene.overlays?.some(isFrameLowerThird);
  if (drill) {
    const { transform, transformOrigin, filter, ...composite } = style;
    style = composite;
    foregroundMotion = { transform, transformOrigin, filter };
    backdropMotion = { transform: `scale(${throughScale(out ? "out" : "in", progress, 0.35)})`, transformOrigin };
  }
  if (look.whip) style.filter = `url(#${filterId})`;
  if (out && opening) {
    style.opacity = Number(style.opacity ?? 1) * transitionProgress(frame, opening.frames, opening.easing);
  }
  if (dipHidden) style.opacity = 0;
  // Text over a photo gets a soft shadow (inherited by every label in the scene).
  const shadow: React.CSSProperties = scene.backdrop ? { textShadow: "0 2px 14px rgba(0,0,0,0.6)" } : {};
  const [dx, dy] = DIR[(out ? tout : tin)?.direction ?? "left"] ?? DIR.left;
  const backdrop = shots ? <AbsoluteFill style={{ transform: viewTransform(farther(view, 0.55), width, height) }}>{children}</AbsoluteFill>
    : scene.type === "canvas" && scene.backdrop ? <AbsoluteFill style={{ transform: canvasBackdrop(scene.props, t, width, height, u) }}>{children}</AbsoluteFill>
    : children;
  const foreground = (
    <MotionBlur id={scene.id} vx={vel.vx} vy={vel.vy} radial={vel.radial} style={{ transform: viewTransform(view, width, height) }}>
      <AbsoluteFill style={{ transform: cam || undefined }}>
        {content}
        {scene.actors && <Actors space="world" />}
      </AbsoluteFill>
      <Overlays heldLabels={holdLabels ? frameLabelsRoot : undefined} />
    </MotionBlur>
  );
  const viewOf = (depth: number) => depth === 1 ? view : farther(view, depth);
  const picturePlane = (depth: number, id: string, body: React.ReactNode, overlays = false) => {
    const velocity = shots && !cutBetween(shots, t - 1 / fps, t)
      ? viewVelocity(farther(viewAt(shots, t - 1 / fps), depth), viewOf(depth), width, height)
      : { vx: 0, vy: 0, radial: 0 };
    const motion = cameraTransform({ ...scene.camera, amount: (scene.camera.amount ?? 1) * depth }, clamp01(t / Math.max(0.1, scene.duration)), t, width, scene.id);
    return <MotionBlur id={`${scene.id}-${id}`} {...velocity} style={{ transform: viewTransform(viewOf(depth), width, height) }}>
      <AbsoluteFill style={{ transform: motion || undefined }}>{body}</AbsoluteFill>
      {overlays && <Overlays heldLabels={holdLabels ? frameLabelsRoot : undefined} />}
    </MotionBlur>;
  };
  const warp = (motion: React.CSSProperties | undefined, node: React.ReactNode) =>
    motion ? <AbsoluteFill style={motion}>{node}</AbsoluteFill> : node;
  return (
    <>
      <AbsoluteFill style={{ ...(scene.theme && { fontFamily: scene.theme.fonts.body, color: scene.theme.colors.text }), ...style, ...shadow }}>
        {look.whip ? (
          <svg width={0} height={0} style={{ position: "absolute" }}>
            <filter id={filterId} x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation={`${whipBlur(look.whip, width) * Math.abs(dx)} ${whipBlur(look.whip, height) * Math.abs(dy)}`} />
            </filter>
          </svg>
        ) : null}
        {solidCrossfade && <AbsoluteFill style={{ backgroundColor: (scene.theme ?? tl.theme).colors.bg }} />}
        {solid && base}
        {scene.layers ? <LayerStack layers={scene.layers}
          background={(depth) => {
            const { x, zoom } = backgroundMotion(depth, t, scene.duration);
            return <AbsoluteFill style={{ backgroundColor: (scene.theme ?? tl.theme).colors.bg, overflow: "hidden" }}>
              <AbsoluteFill style={{ transform: depth ? `translateX(${x * 100}%) scale(${zoom})` : undefined }}>{children}</AbsoluteFill>
            </AbsoluteFill>;
          }}
          content={(depth) => warp(foregroundMotion, picturePlane(depth, "content", content, true))}
          animation={(depth) => <>{scene.actors && <>{warp(foregroundMotion, picturePlane(depth, "animation", <Actors space="world" />))}<Actors space="screen" /></>}</>}
          fx={(depth) => depth === 0 ? <SceneEffects /> : warp(foregroundMotion, picturePlane(depth, "fx", <SceneEffects />))} />
          : <>
            {warp(backdropMotion, backdrop)}
            {warp(foregroundMotion, foreground)}
            {scene.actors && <Actors space="screen" />}
          </>}
        {/* The header is frame chrome: it rides the transition but not the camera, so a push-in cannot crop it. */}
        {header}
        {scene.chapterCard && <ChapterCard card={scene.chapterCard} frame={frame - (tin?.lead ?? 0)} />}
      </AbsoluteFill>
      {holdLabels && (
        <AbsoluteFill style={{ ...(scene.theme && { fontFamily: scene.theme.fonts.body, color: scene.theme.colors.text }), ...shadow, zIndex: 1, pointerEvents: "none" }}>
          <Overlays frameLabels={frameLabelsRoot} />
        </AbsoluteFill>
      )}
    </>
  );
};

const SceneVisual: React.FC<{ scene: Scene; theme: Theme; ownBackdrop: boolean }> = ({ scene, theme, ownBackdrop }) => {
  const Comp = Object.hasOwn(SCENES, scene.type) ? SCENES[scene.type] : undefined;
  if (!Comp) throw new Error(`unknown scene type "${scene.type}" in scene "${scene.id}"`);
  const lead = scene.transitionIn?.lead ?? 0;
  const length = lead + scene.durationInFrames + (scene.transitionOut?.tail ?? 0);
  const collage = theme.name === "playful-collage" && theme.background === "plain" && (!scene.background || scene.background === "default");
  const SceneBackdrop = SCENE_BACKDROPS.get(scene.type);
  return (
    <Sequence name={`${scene.id} · ${scene.type}`} from={scene.from - lead} durationInFrames={length}>
      <SceneContext.Provider value={scene}>
        <SceneFrame
          scene={scene}
          length={length}
          base={(scene.layers || !ownBackdrop) && <AbsoluteFill style={{ backgroundColor: theme.colors.bg }}>{!scene.layers && <Backdrop variant={theme.background} />}</AbsoluteFill>}
          content={<Comp {...scene.props} />}
          header={scene.header && <Header {...scene.header} />}
        >
          {scene.backdrop
            ? <><MediaFill asset={scene.backdrop.asset} motion={backdropMediaMotion(scene.backdrop.motion, !!scene.layers)} dim={scene.backdrop.dim} blur={scene.backdrop.blur} startFrom={scene.backdrop.startFrom} grade={scene.backdrop.grade} /><Credit asset={scene.backdrop.asset} corner="bottom-right" /></>
            : SceneBackdrop && (!scene.background || scene.background === "default") ? <SceneBackdrop />
            : collage ? <CollageBackdrop />
              : scene.layers ? <Freeze frame={0}><Backdrop variant={scene.background ?? "default"} /></Freeze>
                : ownBackdrop ? <Backdrop variant={scene.background ?? theme.background} />
                : scene.background && scene.background !== "default" && scene.background !== theme.background && <Backdrop variant={scene.background} />}
        </SceneFrame>
      </SceneContext.Provider>
    </Sequence>
  );
};

function dipTrackOpacity(scenes: Scene[], frame: number): number | undefined {
  for (const scene of scenes) {
    const tr = scene.transitionIn;
    if (tr?.type !== "dip" || !tr.frames) continue;
    const local = frame - scene.from + tr.lead;
    if (local < 0 || local >= tr.frames) continue;
    return dipOpacity(frame < scene.from ? "out" : "in", local, tr.frames, tr.lead, tr.easing);
  }
}

function themeBackdropOpacity(scenes: Scene[], frame: number) {
  let alpha = 0;
  for (const [i, scene] of scenes.entries()) {
    if (scene.layers) continue;
    const tin = scene.transitionIn;
    const tout = scene.transitionOut;
    const first = scene.from - (tin?.lead ?? 0);
    const last = scene.from + scene.durationInFrames + (tout?.tail ?? 0);
    if (frame < first || frame >= last) continue;
    const entering = frame - first;
    const leaving = frame - (last - (tout?.frames ?? 0));
    const opacity = scenes[i - 1]?.layers && tin?.type === "fade" && entering < tin.frames
      ? transitionProgress(entering, tin.frames, tin.easing)
      : scenes[i + 1]?.layers && tout?.type === "fade" && !tout.nextOpaque && leaving >= 0
        ? 1 - transitionProgress(leaving, tout.frames, tout.easing)
        : 1;
    alpha = Math.max(alpha, opacity);
  }
  return alpha;
}

export const VisualTrack: React.FC = () => {
  const { scenes, theme, totalFrames } = useTimeline();
  const frame = useCurrentFrame();
  const last = scenes.at(-1);
  const frames = last?.transitionOut?.type === "fade" ? Math.min(last.transitionOut.frames, last.durationInFrames) : 0;
  const local = frame - (totalFrames - frames);
  const closing = frames > 0 && local >= 0 ? 1 - closingFade(local, frames) : undefined;
  // Fade the complete side of a dip, including any theme backdrop exposed by that scene.
  const dip = dipTrackOpacity(scenes, frame);
  const opacity = closing === undefined && dip === undefined ? undefined : (closing ?? 1) * (dip ?? 1);
  const first = scenes[0];
  const backdropOpacity = themeBackdropOpacity(scenes, frame);
  return (
    <>
      {opacity !== undefined && <AbsoluteFill style={{ backgroundColor: "#000" }} />}
      <AbsoluteFill style={{ opacity, isolation: "isolate" }}>
        <AbsoluteFill style={{ backgroundColor: (first?.theme ?? theme).colors.bg }} />
        <SceneContext.Provider value={first?.theme ? first : null}>
          {backdropOpacity > 0 && <AbsoluteFill style={{ opacity: backdropOpacity }}><Backdrop variant={(first?.theme ?? theme).background} /></AbsoluteFill>}
        </SceneContext.Provider>
        {scenes.map((scene, i) => <SceneVisual key={scene.id} scene={scene} theme={scene.theme ?? theme}
          ownBackdrop={Boolean(scene.theme || scenes[i - 1]?.theme || first?.theme)} />)}
      </AbsoluteFill>
    </>
  );
};
