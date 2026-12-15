import React from "react";
import { clamp01, easeOut } from "../engine/motion";

export type HudKind = "route-tree" | "comment-feed" | "progress-bar" | "lock";
type HudState = { label?: string; text?: string; entries?: string[]; value?: number; max?: number; locked?: boolean };

export const GameHud: React.FC<{ kind: HudKind; state: HudState; age: number; accent: string; font: string }> = ({ kind, state, age, accent, font }) => {
  const titles = { "route-tree": "ROUTE", "comment-feed": "COMMENTS", "progress-bar": "PROGRESS", lock: "STATUS" };
  const height = { "route-tree": 220, "comment-feed": 220, "progress-bar": 132, lock: 132 }[kind];
  const reveal = (delay: number, time = 0.42) => easeOut(clamp01((age - delay) / time));
  const entries = state.entries ?? [];
  const progress = clamp01((state.value ?? 0) / (state.max && state.max > 0 ? state.max : 100)) * reveal(0.18, 0.9);
  const locked = state.locked !== false;
  const line: React.CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
  const stamp = (p: number): React.CSSProperties => ({ opacity: p, transform: `translateY(${10 * (1 - p)}px)` });
  return (
    <svg width="100%" height="100%" viewBox={`0 0 480 ${height}`}>
      <rect x="2" y="2" width="476" height={height - 7} rx="18" fill="#fffaf0" stroke={accent} strokeWidth="3" />
      <path d="M3 20Q3 3 20 3H460Q477 3 477 20V44H3Z" fill={accent} fillOpacity="0.19" />
      <foreignObject x="21" y="10" width="374" height="30">
        <div style={{ ...line, fontFamily: font, color: "#202a41", fontSize: 20, fontWeight: 800 }}>{state.label ?? titles[kind]}</div>
      </foreignObject>
      {[0, 1, 2].map((i) => <circle key={i} cx={421 + i * 15} cy="23" r="4" fill={accent} />)}
      {kind === "route-tree" && <>
        <rect x="21" y="111" width="132" height="46" rx="10" fill={accent} fillOpacity="0.22" />
        <foreignObject x="31" y="121" width="113" height="27"><div style={{ ...line, fontFamily: font, fontWeight: 800, color: "#202a41" }}>{state.text ?? "START"}</div></foreignObject>
        {entries.map((entry, i) => {
          const y = 65 + i * (138 / Math.max(1, entries.length - 1));
          const p = reveal(0.24 + i * 0.26);
          return <g key={i} opacity={p}>
            <path d={`M154 134H189V${y}H219`} fill="none" stroke={accent} strokeWidth="3" strokeDasharray="220" strokeDashoffset={220 * (1 - p)} />
            <rect x="219" y={y - 14} width="240" height="28" rx="7" fill={accent} fillOpacity="0.15" />
            <foreignObject x="232" y={y - 11} width="214" height="24"><div style={{ ...line, fontFamily: font, color: "#202a41", fontSize: 16, fontWeight: 700 }}>{entry}</div></foreignObject>
          </g>;
        })}
      </>}
      {kind === "comment-feed" && entries.map((entry, i) => {
        const y = 53 + i * 39;
        return <foreignObject key={i} x="21" y={y} width="438" height="39">
          <div style={{ ...stamp(reveal(0.18 + i * 0.34)), display: "flex", alignItems: "center", gap: 11, height: 33, padding: "0 9px", borderRadius: 9, background: i % 2 ? "#ffefda" : "#eaf5fa", color: "#202a41", fontFamily: font, fontWeight: 650 }}>
            <span style={{ borderRadius: "50%", background: accent, width: 17, height: 17, flexShrink: 0, opacity: 1 - i * 0.12 }} />
            <span style={line}>{entry}</span>
          </div>
        </foreignObject>;
      })}
      {kind === "progress-bar" && <>
        <rect x="21" y="94" width="438" height="18" rx="9" fill="#f0dfcb" />
        <rect x="21" y="94" width={438 * progress} height="18" rx="9" fill={accent} />
        <foreignObject x="21" y="55" width="438" height="32">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontFamily: font, color: "#202a41", fontWeight: 800, fontSize: 22 }}><span style={line}>{state.text}</span><span>{Math.round(progress * 100)}%</span></div>
        </foreignObject>
      </>}
      {kind === "lock" && <g opacity={reveal(0.12)}>
        <g transform={`translate(46 ${89 + 12 * (1 - reveal(0.12))})`}>
          <path d="M-13 -4V-15A13 13 0 0 1 13 -15V-4" transform={locked ? undefined : "rotate(25 -13 -4)"} fill="none" stroke={accent} strokeWidth="6" strokeLinecap="round" />
          <rect x="-19" y="-6" width="38" height="26" rx="6" fill={accent} />
          <circle cy="6" r="3" fill="#fffaf0" />
        </g>
        <foreignObject x="82" y="69" width="371" height="42">
          <div style={{ ...line, fontFamily: font, color: "#202a41", fontSize: 24, fontWeight: 800 }}>{state.text ?? (locked ? "LOCKED" : "UNLOCKED")}</div>
        </foreignObject>
      </g>}
    </svg>
  );
};
