import React, { useLayoutEffect, useRef } from "react";
import { cancelRender, continueRender, delayRender } from "remotion";

function textRegions(root: HTMLElement) {
  const frame = root.getBoundingClientRect();
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx || !frame.width || !frame.height) return [];
  const colors = new Map<string, number[]>();
  const regions = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    const el = node.parentElement;
    if (!text || !el || el.closest("[data-probe=skip],style,script,title,desc")) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== "visible") continue;
    let opacity = 1;
    let { left, right, top, bottom } = frame;
    for (let ancestor: Element | null = el; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
      const css = getComputedStyle(ancestor);
      opacity *= Number(css.opacity);
      if (css.display === "inline" || css.overflowX === "visible" && css.overflowY === "visible") continue;
      const clip = ancestor.getBoundingClientRect();
      if (css.overflowX !== "visible") [left, right] = [Math.max(left, clip.left), Math.min(right, clip.right)];
      if (css.overflowY !== "visible") [top, bottom] = [Math.max(top, clip.top), Math.min(bottom, clip.bottom)];
    }
    if (opacity < 0.75) continue;
    const isSvg = el instanceof SVGElement;
    const color = isSvg ? style.fill : style.webkitTextFillColor || style.color;
    if (!CSS.supports("color", color)) continue;
    if (!colors.has(color)) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      colors.set(color, [...ctx.getImageData(0, 0, 1, 1).data]);
    }
    const rgba = colors.get(color)!;
    if (!rgba[3]) continue;
    const caption = el.closest("[data-caption]");
    const size = parseFloat(style.fontSize);
    const large = !caption?.hasAttribute("data-caption-preset")
      && (size >= 24 || (size >= 56 / 3 && Number(style.fontWeight) >= 700));
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      const [l, t, rr, b] = [Math.max(left, r.left), Math.max(top, r.top), Math.min(right, r.right), Math.min(bottom, r.bottom)];
      if (rr <= l || b <= t) continue;
      regions.push({
        text: (caption?.textContent ?? text).slice(0, 80), kind: caption ? "caption" : "text", scene: caption?.getAttribute("data-caption"),
        box: [(l - frame.left) / frame.width, (t - frame.top) / frame.height, (rr - frame.left) / frame.width, (b - frame.top) / frame.height],
        color: rgba.slice(0, 3), alpha: (rgba[3] / 255) * opacity, large,
      });
    }
  }
  return regions;
}

export const ContrastProbe: React.FC<{ mode: "measure" | "background"; frame: number }> = ({ mode, frame }) => {
  const marker = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (mode !== "measure") return;
    const root = marker.current?.closest<HTMLElement>("[data-probe=frame]");
    if (!root) return;
    const handle = delayRender("QC contrast text regions");
    let active = true;
    let raf = 0, tries = 0;
    const measure = () => {
      const { width, height } = root.getBoundingClientRect();
      if (!width || !height) {
        if (++tries < 60) raf = requestAnimationFrame(measure);
        else cancelRender(new Error("QC contrast probe could not measure the composition"));
        return;
      }
      void document.fonts.ready.then(() => {
        if (!active) return;
        active = false;
        console.log(`ONEVIDEO_CONTRAST ${JSON.stringify({ frame, regions: textRegions(root) })}`);
        continueRender(handle);
      });
    };
    raf = requestAnimationFrame(measure);
    return () => { cancelAnimationFrame(raf); if (active) { active = false; continueRender(handle); } };
  }, [mode, frame]);
  return mode === "measure" ? <span ref={marker} hidden /> : (
    <style>{`
      [data-probe=frame], [data-probe=frame] * {
        -webkit-text-fill-color: transparent !important;
        -webkit-text-stroke-color: transparent !important;
        text-shadow: none !important;
      }
      [data-probe=frame] :is(svg text, svg tspan, svg textPath) {
        fill: transparent !important;
        stroke: transparent !important;
      }
    `}</style>
  );
};
