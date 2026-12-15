import React from "react";
import { AbsoluteFill } from "remotion";
import type { Plane, SceneLayers } from "./types";

export const LayerStack: React.FC<{
  layers: SceneLayers;
  background: (depth: number) => React.ReactNode;
  content: (depth: number) => React.ReactNode;
  animation: (depth: number) => React.ReactNode;
  fx: (depth: number) => React.ReactNode;
}> = ({ layers, background, content, animation, fx }) => {
  const plane = (kind: string, config: Plane | undefined, children: React.ReactNode) =>
    <AbsoluteFill data-layer={kind} style={{ opacity: config?.opacity, mixBlendMode: config?.blend }}>
      {children}
    </AbsoluteFill>;
  return <AbsoluteFill style={{ isolation: "isolate" }}>
    {plane("background", layers.background, background(layers.background?.depth ?? 0.55))}
    {plane("content", layers.content, content(layers.content?.depth ?? 1))}
    {plane("animation", layers.animation, animation(layers.animation?.depth ?? 1))}
    {plane("fx", layers.fx, fx(layers.fx?.depth ?? 0))}
  </AbsoluteFill>;
};
