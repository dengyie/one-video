import React from "react";
import { AbsoluteFill } from "remotion";
import type { Timeline } from "./types";
import { TimelineContext } from "./context";
import { FilmLook } from "../components/Overlay";
import { AudioTracks } from "./Audio";
import { DeliveryOverlays } from "./DeliveryOverlays";
import { QcBounds } from "./QcBounds";
import { VisualTrack } from "./Visuals";

export const Video: React.FC<Timeline & { cleanMaster?: boolean }> = ({ cleanMaster, ...timeline }) => {
  const { theme } = timeline;
  return (
    <TimelineContext.Provider value={timeline}>
      <AbsoluteFill data-probe="frame" style={{ backgroundColor: theme.colors.bg, fontFamily: theme.fonts.body, color: theme.colors.text }}>
        <VisualTrack />
        <AudioTracks />
        <FilmLook />
        {!cleanMaster && <DeliveryOverlays />}
        <QcBounds />
      </AbsoluteFill>
    </TimelineContext.Provider>
  );
};
