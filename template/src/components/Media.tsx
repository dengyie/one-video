import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AbsoluteFill, Freeze, Img, OffthreadVideo, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame } from "remotion";
import { useLayout, useScene, useTheme, useTime, useTimeline } from "../engine/context";
import type { Asset, GradeSpec } from "../engine/types";
import { combineMediaFilter, gradeToMediaStyle, resolveGrade } from "../../../shared/grade.mjs";
import { mediaDimGradient } from "../../../shared/mediadim.mjs";
import { mediaFillFraming } from "../../../shared/media-framing.mjs";
import { mediaFrame } from "../../../shared/media-timing.mjs";
import { resolveLabelFont, resolveSurface } from "../../../shared/theme.mjs";
import { drawMediaColor, mediaColor, type MediaColor } from "./MediaColor";

// 1-based index into a clip's frame sequence at source time `s` seconds (held at the last frame).
export const seqIndex = (a: Asset, s: number) => mediaFrame(s, a.fps ?? 30, a.frames ?? 1);
export const seqSrc = (a: Asset, s: number) => staticFile(`${a.seq}/${String(seqIndex(a, s)).padStart(4, "0")}.jpg`);

export function useMediaSize(src: string | null, video: boolean) {
  const [size, setSize] = useState<{ src: string; width: number; height: number; done: () => void }>();
  useLayoutEffect(() => {
    if (!src) return;
    const handle = delayRender(`media size: ${src}`);
    let pending = true;
    const done = () => { if (pending) { pending = false; continueRender(handle); } };
    const media = document.createElement(video ? "video" : "img");
    const ready = (width: number, height: number) => setSize({ src, width, height, done });
    if (media instanceof HTMLVideoElement) {
      media.preload = "metadata";
      media.onloadedmetadata = () => ready(media.videoWidth, media.videoHeight);
    } else {
      media.onload = () => ready(media.naturalWidth, media.naturalHeight);
    }
    media.onerror = () => cancelRender(new Error(`could not read media size from ${src}`));
    media.src = src;
    return () => {
      media.onload = media.onerror = null;
      if (media instanceof HTMLVideoElement) media.onloadedmetadata = null;
      done();
    };
  }, [src, video]);
  useLayoutEffect(() => { size?.done(); }, [size]);
  return size?.src === src ? size : undefined;
}

// A video clip: its JPEG sequence frame by frame when extracted (light, deterministic), otherwise
// <OffthreadVideo>. Holds the last frame once the clip runs out. `startFrom` is in seconds;
// `time` (seconds into the clip) overrides the frame clock, e.g. for a speed ramp.
type MediaProps = { a: Asset; style: React.CSSProperties; startFrom?: number; muted?: boolean; time?: number };
type FrameCallback = (source: CanvasImageSource) => void;

export const ClipVideo: React.FC<MediaProps & { onFrame?: FrameCallback }> = ({ a, style, startFrom = 0, muted = true, time, onFrame }) => {
  const frame = useCurrentFrame();
  const tl = useTimeline();
  if (a.seq && a.frames) return <Img src={seqSrc(a, time ?? startFrom + frame / tl.fps)} style={style} onImageFrame={onFrame} />;
  if (time !== undefined) {
    // Seek inside the chosen source frame, not on the timestamp boundary between frames.
    const s = a.fps ? (mediaFrame(time, a.fps, a.frames) - 0.5) / a.fps : time;
    return <Freeze frame={0}>
      <OffthreadVideo src={staticFile(a.src)} style={style} trimBefore={s * tl.fps} muted onVideoFrame={onFrame} />
    </Freeze>;
  }
  return <OffthreadVideo src={staticFile(a.src)} style={style} muted={muted} startFrom={Math.round(startFrom * tl.fps)} onVideoFrame={onFrame} />;
};

export type Motion = "in" | "out" | "left" | "right" | "up" | "none";

export const mediaGrade = (project: GradeSpec | false | undefined, asset: Asset, scene?: GradeSpec | false) =>
  gradeToMediaStyle(resolveGrade(project, asset.grade, scene)).filter;

export function mediaStyle(style: React.CSSProperties, gradeFilter?: string, blurPx?: number) {
  if (!gradeFilter && !blurPx) return style;
  return { ...style, filter: [combineMediaFilter(gradeFilter, blurPx), style.filter].filter(Boolean).join(" ") };
}

const decodedStyle: React.CSSProperties = { position: "absolute", width: 0, height: 0, visibility: "hidden" };

const GradedMedia: React.FC<MediaProps & { color: MediaColor }> = ({ a, style, color, ...video }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef(color);
  colorRef.current = color;
  const onFrame: FrameCallback = useCallback((frame) => {
    if (!ref.current) return;
    try {
      if (!(frame instanceof HTMLImageElement || frame instanceof HTMLVideoElement)) throw new Error("Unsupported media color frame source");
      drawMediaColor(ref.current, frame, colorRef.current);
    }
    catch (error) { cancelRender(error instanceof Error ? error : new Error(String(error))); }
  }, [color.key]);
  return <>
    <canvas ref={ref} style={style} />
    {a.kind === "video" ? <ClipVideo a={a} style={decodedStyle} {...video} onFrame={onFrame} />
      : <Img src={staticFile(a.src)} style={decodedStyle} onImageFrame={onFrame} />}
  </>;
};

export const MediaAsset: React.FC<MediaProps & { applyProjectGrade?: boolean }> = ({ a, style: baseStyle, applyProjectGrade, ...video }) => {
  const { colorBackend, grade } = useTimeline();
  const color = mediaColor(a, colorBackend);
  const style = applyProjectGrade ? mediaStyle(baseStyle, mediaGrade(grade, a)) : baseStyle;
  return color ? <GradedMedia a={a} style={style} color={color} {...video} />
    : a.kind === "video" ? <ClipVideo a={a} style={style} {...video} /> : <Img src={staticFile(a.src)} style={style} />;
};

// Full-bleed image/video with a slow Ken Burns move over the scene length.
export const MediaFill: React.FC<{ asset: string; motion?: Motion; fit?: "cover" | "contain"; dim?: number; blur?: number; startFrom?: number; muted?: boolean; grade?: GradeSpec | false }> = ({
  asset, motion = "in", fit = "cover", dim, blur = 0, startFrom = 0, muted = true, grade,
}) => {
  const tl = useTimeline();
  const scene = useScene();
  const theme = useTheme();
  const t = useTime();
  const { u } = useLayout();
  const a = tl.assets[asset];
  if (!a) throw new Error(`asset "${asset}" not in timeline.assets`);
  const { scale, xPercent, yPercent } = mediaFillFraming(motion, t, scene.duration);
  const tf =
    motion === "in" || motion === "out" ? `scale(${scale})` :
    motion === "left" || motion === "right" ? `scale(${scale}) translateX(${xPercent}%)` :
    motion === "up" ? `scale(${scale}) translateY(${yPercent}%)` : "none";
  // A blurred backdrop is scaled a little more so the soft edge never shows.
  const style = mediaStyle({ width: "100%", height: "100%", objectFit: fit, transform: blur > 0 ? `${tf === "none" ? "" : tf} scale(1.06)` : tf }, mediaGrade(tl.grade, a, grade), Math.max(0, blur) * u);
  return (
    <AbsoluteFill style={{ backgroundColor: theme.colors.bg, overflow: "hidden" }}>
      <MediaAsset a={a} style={style} startFrom={startFrom} muted={muted} />
      <AbsoluteFill style={{ background: mediaDimGradient(dim) }} />
    </AbsoluteFill>
  );
};

export const Credit: React.FC<{ asset: string; corner?: "top-left" | "bottom-right" }> = ({ asset, corner = "top-left" }) => {
  const tl = useTimeline();
  const label = resolveSurface(tl.theme.colors, "credit");
  const { u, pad, portrait } = useLayout();
  const a = tl.assets[asset];
  const c = a?.credit;
  if (!c || a.hideCredit) return null;
  // bottom-right sits under the caption band, clear of the header and the watermark.
  const place: React.CSSProperties = corner === "bottom-right"
    ? { right: pad, bottom: (portrait ? 40 : 12) * u, fontSize: 14 * u, textAlign: "right" }
    : { left: pad, top: (portrait ? 64 : 24) * u, fontSize: 16 * u };
  return (
    <div data-probe="skip" style={{ position: "absolute", ...place, background: label.background, color: label.ink ?? "rgba(255,255,255,0.6)", fontFamily: resolveLabelFont(tl.theme.fonts), textShadow: label.ink === undefined ? "0 1px 3px rgba(0,0,0,0.8)" : undefined, maxWidth: "60%" }}>
      {c}
    </div>
  );
};
