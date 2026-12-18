import React from "react";
import { AbsoluteFill } from "remotion";
import { FragmentFrame, FragmentGrid, FragmentTexture } from "../components/FragmentFrame";
import { fitFont, useLayout, useTheme, useTime } from "../engine/context";
import { progress } from "../engine/motion";
import { MOON_PHASES, moonLightPath } from "../../../shared/tableau.mjs";

const paperPaths = {
  drop: ["M50 5C43 22 19 47 19 65a31 31 0 0 0 62 0C81 47 57 22 50 5Z", "M34 69Q28 59 42 44"],
  leaf: ["M12 79C5 36 39 11 90 10 91 60 61 91 21 84L7 97l-5-6Z", "M19 80 73 29M44 58l-1-17m2 16 20-1"],
  sun: ["M50 4 59 22 76 12 77 34 97 38 84 52 95 71 74 72 70 93 53 82 37 96 30 77 10 79 19 59 3 45 24 38 24 17 42 26Z", "M50 29a21 21 0 1 0 0 42 21 21 0 1 0 0-42Z"],
  cloud: ["M22 78a20 20 0 1 1 4-39 25 25 0 0 1 48 4 18 18 0 1 1 5 35Z", "M22 58q2-10 13-9m7-10q8-11 19-5m-2 33h18"],
  spark: ["M50 4 63 35 97 50 63 63 50 97 37 63 4 50 37 35Z", "M50 25v50M25 50h50"],
  earth: ["M50 7a43 43 0 1 0 0 86 43 43 0 1 0 0-86Z", "M21 27l17-7 9 12-10 15 11 10-5 17-12-7-3-14-12-8Zm36 17 17-16 12 10 1 12-13 5-8 22-9-14Z"],
  lamp: ["M18 83h57v9H18Zm22-3h12V51l14-19-7-8-19 24ZM61 14q13-11 24 1l11 15-29 18-11-18q-4-8 5-16Z", "M69 46 94 31m-17 23 5 8m6-15 8 5M25 87h40"],
  orbit: ["M5 51a45 28 0 1 0 90 0 45 28 0 1 0-90 0Zm9 0a36 20 0 1 1 72 0 36 20 0 1 1-72 0ZM44 50a10 10 0 1 0 20 0 10 10 0 1 0-20 0Z", "M66 26l8 2-6 5m-36 40-8-2 6-5"],
  eye: ["M5 50q45-63 90 0-45 63-90 0Z", "M50 32a18 18 0 1 0 0 36 18 18 0 1 0 0-36Zm4 12 6-4"],
  compass: ["M50 8a42 42 0 1 0 0 84 42 42 0 1 0 0-84Z", "M64 33 55 56 34 67 44 44Zm-14-17v6m0 56v6M16 50h6m56 0h6"],
  bulb: ["M39 73C38 59 22 52 22 34a28 28 0 1 1 56 0c0 18-16 25-17 39H39Zm2 6h18l-4 11H45Z", "M45 67V46l-7-9m17 30V46l7-9m-24 0 12 6 12-6"],
  clock: ["M50 7a43 43 0 1 0 0 86 43 43 0 1 0 0-86Z", "M50 18v7m0 50v7M18 50h7m50 0h7M50 31v20l15 9"],
  gear: ["M42 7h16l3 12 8 4 12-5 10 13-7 10v11l8 10-8 14-13-4-9 5-2 13H43l-3-12-9-4-12 5L9 65l8-10V44L9 34l8-15 13 4 9-5Z", "M50 33a16 16 0 1 0 0 32 16 16 0 1 0 0-32Z"],
  chart: ["M12 55h20v28H12Zm29-16h20v44H41Zm29-22h20v66H70ZM7 88h86v6H7Z", "M16 48 39 29l16 2 17-17m-8 0h8v8"],
  rocket: ["M35 67C34 39 52 16 82 8c3 29-9 54-33 66l-7-1Zm-1-12L18 66l-1 15 22-10Zm21 19-8 20 15-6 7-20ZM32 78 18 91l3-13 8-6Z", "M62 31a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM37 56l15 12"],
};
type Shape = keyof typeof paperPaths | `moon-${keyof typeof MOON_PHASES}`;
type Piece = { label: string; shape: Shape; detail?: string; badge?: string; t: number };

const PaperCut: React.FC<{ shape: Shape; color: string; shadow: string }> = ({ shape, color, shadow }) => {
  if (shape in paperPaths) {
    const [body, lines] = paperPaths[shape as keyof typeof paperPaths];
    return <>
      <path d={body} fill={shadow} fillRule="evenodd" transform="translate(4 6)" />
      <path d={body} fill={color} fillRule="evenodd" stroke={color} strokeWidth="2" strokeLinejoin="round" />
      <path d={lines} fill="none" stroke="#fff" strokeOpacity=".75" strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round" />
    </>;
  }
  const phase = shape.slice(5) as keyof typeof MOON_PHASES;
  const light = moonLightPath(MOON_PHASES[phase]);
  return <>
    <circle cx="54" cy="56" r="41" fill={shadow} />
    <circle cx="50" cy="50" r="41" fill={color} />
    {light && <path d={light} transform="translate(50 50) scale(41)" fill="#fff4cf" />}
    <path d="M27 29q15-15 32-11" fill="none" stroke="#fff" opacity=".55" strokeWidth="3" strokeLinecap="round" />
    <g fill={color} stroke="#fff" strokeWidth="1.4" fillOpacity=".24" strokeOpacity=".35">
      <circle cx="34" cy="47" r="8" /><circle cx="65" cy="57" r="7" /><circle cx="47" cy="72" r="5" /><circle cx="65" cy="34" r="4" />
    </g>
  </>;
};

export const PaperBackdrop = () => <FragmentTexture craft />;

export const PaperExplainerScene: React.FC<{ title: string; pieces: Piece[] }> = ({ title, pieces }) => {
  const time = useTime();
  const { colors, palette } = useTheme();
  const { u, narrow, width, pad } = useLayout();
  const room = narrow ? (width - 2 * pad) * 0.49 : (width - 2 * pad) / Math.max(1, pieces.length) - 68 * u;
  return <FragmentFrame title={title} tag="纸片图解">
    <FragmentGrid>{pieces.map(({ label, shape, detail, badge, t }, i) => {
      const p = progress(time, t, 0.72);
      const pivot = i % 2 ? 1 : -1;
      const color = palette[i % palette.length];
      return <div key={i} style={{ position: "relative", minHeight: 0, minWidth: 0, opacity: p,
        transform: `translateY(${(1 - p) * -62 * u}px) rotate(${pivot * (2 + (1 - p) * 13)}deg)`,
        filter: `drop-shadow(${5 * u}px ${10 * u}px ${5 * u}px #74451944)` }}>
        <AbsoluteFill style={{ backgroundColor: colors.surface,
          clipPath: "polygon(1% 2%, 16% 0, 26% 2%, 47% 1%, 66% 2%, 99% 0, 98% 31%, 100% 68%, 99% 97%, 75% 100%, 57% 98%, 29% 100%, 0 97%, 2% 65%, 0 34%)",
          backgroundImage: `repeating-linear-gradient(0deg, transparent 0 ${23 * u}px,${colors.bg} ${23 * u}px ${24 * u}px)` }} />
        <div style={{ position: "absolute", top: -5 * u, left: "38%", width: "24%", height: 27 * u, opacity: .42,
          background: `repeating-linear-gradient(130deg,${color} 0 4px,transparent 4px 8px), ${colors.bg}`,
          clipPath: "polygon(1% 0,100% 0,96% 22%,100% 42%,97% 66%,100% 100%,0 100%,4% 75%,0 42%,3% 21%)",
          transform: `rotate(${pivot * 7}deg)` }} />
        <div style={{ position: "absolute", top: 19 * u, right: 23 * u, color: colors.muted, fontSize: 19 * u, fontWeight: 650 }}>
          {String(i + 1).padStart(2, "0")}
        </div>
        <AbsoluteFill style={{ padding: `${(narrow ? 14 : 44) * u}px ${22 * u}px ${24 * u}px`, display: "flex", flexDirection: narrow ? "row" : "column", alignItems: "center", justifyContent: "space-evenly", gap: 10 * u }}>
          <svg viewBox="0 0 112 112" style={{ flex: narrow ? "0 0 30%" : "1 1 0", width: narrow ? "30%" : "76%", height: narrow ? "92%" : "auto", minHeight: 0, overflow: "visible",
            transform: `rotate(${Math.sin(time * 2.5 + i * 2) * 4 + (1 - p) * 20}deg) scale(${0.7 + p * 0.3})` }}>
            <g transform="translate(5 5)"><PaperCut shape={shape} color={color} shadow={colors.border} /></g>
          </svg>
          <div style={{ flex: "none", maxWidth: room, textAlign: narrow ? "left" : "center", color: colors.onSurface ?? colors.text }}>
            {badge && <div style={{ display: "inline-block", borderRadius: 100 * u, border: `1px solid ${colors.border}`,
              background: colors.bg, color: colors.text, padding: `${3 * u}px ${10 * u}px`, marginBottom: 5 * u, fontSize: fitFont(badge, room - 22 * u, 20 * u), fontWeight: 700 }}>{badge}</div>}
            <div style={{ fontSize: fitFont(label, room, 48 * u), fontWeight: 800, whiteSpace: "nowrap", lineHeight: 1.15 }}>{label}</div>
            {detail && <div style={{ marginTop: 4 * u, fontSize: fitFont(detail, room, 26 * u), color: colors.onSurface ?? colors.muted, lineHeight: 1.2 }}>{detail}</div>}
          </div>
        </AbsoluteFill>
      </div>;
    })}</FragmentGrid>
  </FragmentFrame>;
};
