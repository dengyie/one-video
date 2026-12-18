import React from "react";
import { moonFraction, moonLightPath } from "../../../shared/tableau.mjs";

type Stage = { W: number; H: number; S: number; t: number };
type DiagramProps = { c: Stage; s: Record<string, any> };

const craters = [
  [-.46, -.16, .24], [.27, .34, .19], [.22, -.44, .15], [-.17, .58, .116],
  [.59, -.14, .09], [-.52, .39, .1], [-.12, -.61, .08], [.06, .06, .12],
];

export const PhasedMoon: React.FC<DiagramProps> = ({ c, s }) => {
  const id = React.useId();
  const fraction = moonFraction(s.phase);
  const path = moonLightPath(fraction);
  return <g transform={`translate(${s.x * c.W} ${s.y * c.H}) scale(${s.r * c.S})`} opacity={s.opacity * s.enter}>
    <defs>
      <radialGradient id={`${id}-halo`}><stop offset=".28" stopColor="#fff8dc" stopOpacity=".8" /><stop offset="1" stopColor="#fff8dc" stopOpacity="0" /></radialGradient>
      <radialGradient id={`${id}-light`} cx=".73" cy=".27" r=".85"><stop stopColor="#fff9df" /><stop offset="1" stopColor="#e5c290" /></radialGradient>
      <radialGradient id={`${id}-shade`} cx=".27" cy=".22" r=".9"><stop stopColor="#65769c" /><stop offset="1" stopColor="#333e61" /></radialGradient>
    </defs>
    <circle r="1.9" fill={`url(#${id}-halo)`} opacity={.22 + .78 * fraction} />
    <g transform={s.litSide === "left" ? "scale(-1 1)" : undefined}>
      <circle r="1" fill={`url(#${id}-shade)`} />
      {path && <path d={path} fill={`url(#${id}-light)`} />}
      <path d="M-.87 -.42A.97 .97 0 0 1 -.19 -.95" fill="none" stroke="#d3e4ff" opacity=".49" strokeWidth=".024" strokeLinecap="round" />
    </g>
    {craters.map(([x, y, r], i) => <g key={i}>
      <circle cx={x} cy={y} r={r} fill="#55455b" opacity=".2" />
      <circle cx={x + r * .08} cy={y + r * .12} r={r * .77} fill="#152341" opacity=".11" />
      <path d={`M${x - r * .64} ${y + r * .45}q${r * .64} ${r * .75} ${r * 1.28} 0`} fill="none" stroke="#fff8de" opacity=".29" strokeWidth=".018" />
    </g>)}
  </g>;
};

export const Orbit: React.FC<DiagramProps> = ({ c, s }) => {
  const rx = s.r * c.S, ry = s.h === undefined ? rx : s.h * c.H / 2;
  if (rx <= 0 || ry <= 0) return null;
  const color = s.color ?? "#455c91", unit = c.S / 1080;
  return <g transform={`translate(${s.x * c.W} ${s.y * c.H})`} opacity={s.opacity * s.enter} fill="none" stroke={color}>
    <ellipse rx={rx} ry={ry} strokeWidth={2.5 * unit} strokeDasharray={`${9 * unit} ${8 * unit}`} opacity=".68" />
    {Array.from({ length: 16 }, (_, i) => {
      const a = Math.PI * i / 8, x = rx * Math.cos(a), y = ry * Math.sin(a);
      const normal = Math.atan2(rx * Math.sin(a), ry * Math.cos(a));
      if (i % 4 === 1) {
        const tangent = Math.atan2(ry * Math.cos(a), -rx * Math.sin(a)) * 180 / Math.PI;
        return <path key={i} transform={`translate(${x} ${y}) rotate(${tangent + (s.facing < 0 ? 180 : 0)}) scale(${unit})`}
          d="M-9-7 3 0-9 7" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />;
      }
      const dx = Math.cos(normal) * 6 * unit, dy = Math.sin(normal) * 6 * unit;
      return <line key={i} x1={x - dx} y1={y - dy} x2={x + dx} y2={y + dy} strokeWidth={1.6 * unit} opacity=".62" />;
    })}
  </g>;
};

export const Lamp: React.FC<DiagramProps> = ({ c, s }) => {
  const id = React.useId();
  const z = s.size * c.S, color = s.color ?? "#c05253";
  return <g transform={`translate(${s.x * c.W} ${s.y * c.H}) scale(${s.facing < 0 ? -z : z} ${z})`} opacity={s.opacity * s.enter}>
    <defs><linearGradient id={id} x1="0%" y1="0%" x2="100%" y2="30%">
      <stop stopColor="#fff3a7" stopOpacity=".9" /><stop offset="1" stopColor="#ffc957" stopOpacity="0" />
    </linearGradient></defs>
    <path d="M.34 -.37 1.27 -.37 1.18 .42 .41 -.13Z" fill={`url(#${id})`} opacity={s.beam} />
    <ellipse cx="-.19" cy=".49" rx=".3" ry=".045" fill="#6e425a" opacity=".18" />
    <path d="M-.19 .41-.28 -.04 .19 -.35" fill="none" stroke="#5d4562" strokeWidth=".08" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M-.2 .4-.3 -.08.19 -.37" fill="none" stroke={color} strokeWidth=".042" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="-.28" cy="-.04" r=".063" fill={color} stroke="#fff1d3" strokeWidth=".014" />
    <path d="M-.48 .49v-.038q.015-.052.075-.052h.43q.05.008.065.052v.038Z" fill={color} />
    <path d="M.08 -.29Q.135 -.48 .26 -.46L.5 -.32 .35 -.14Z" fill={color} />
    <path d="M.135 -.32Q.175 -.43 .24 -.426L.40 -.33" fill="none" stroke="#fff1d3" strokeOpacity=".65" strokeWidth=".018" strokeLinecap="round" />
    <ellipse cx=".425" cy="-.23" rx=".037" ry=".117" transform="rotate(40 .425 -.23)" fill="#684969" />
    <ellipse cx=".431" cy="-.226" rx=".023" ry=".093" transform="rotate(40 .431 -.226)" fill="#fff1ad" opacity={.45 + s.beam * .55} />
  </g>;
};

export const Earth: React.FC<DiagramProps> = ({ c, s }) => {
  const id = React.useId();
  return <g transform={`translate(${s.x * c.W} ${s.y * c.H}) scale(${s.r * c.S})`} opacity={s.opacity * s.enter}>
    <defs>
      <clipPath id={`${id}-disc`}><circle r="1" /></clipPath>
      <radialGradient id={`${id}-ocean`} cx=".38" cy=".28" r=".8"><stop stopColor="#75dfea" /><stop offset="1" stopColor="#317ebc" /></radialGradient>
      <linearGradient id={`${id}-shade`}><stop stopColor="#233563" stopOpacity=".06" /><stop offset="1" stopColor="#233563" stopOpacity=".74" /></linearGradient>
    </defs>
    <circle r="1.09" fill="#9bdafa" opacity=".8" />
    <circle r="1.04" fill="#c5f3ff" />
    <circle r="1" fill={`url(#${id}-ocean)`} />
    <g clipPath={`url(#${id}-disc)`}>
      <path d="M-.99-.72-.64-.68-.47-.79-.21-.68-.11-.46-.25-.36-.31-.18-.48-.1-.4.06-.26.12-.13.31-.26.53-.32.76-.46.58-.48.36-.64.13-.64-.01-.8-.14-.86-.37ZM.14-.56.34-.68.6-.61.63-.48.84-.46.99-.33.91-.12.71-.15.53.02.46.25.35.42.15.37.06.19.1.04-.02-.09.06-.28.26-.29.16-.4ZM.62.55.76.36.94.41 1.04.57.86.69Z" fill="#81cd8a" stroke="#d4f3af" strokeWidth=".026" strokeLinejoin="round" />
      <path d="M-.81-.28q.3-.12.58-.03m.51-.18q.4-.09.59.02M-.38.62q.35-.09.6.03" fill="none" stroke="#fff" strokeOpacity=".66" strokeWidth=".035" strokeLinecap="round" />
      <path d="M0-1A1 1 0 0 1 0 1C.33 .59.38-.65 0-1Z" transform={s.litSide === "right" ? "scale(-1 1)" : undefined} fill={`url(#${id}-shade)`} />
    </g>
  </g>;
};

export const Ray: React.FC<DiagramProps> = ({ c, s }) => {
  const len = s.size * c.S, h = s.h * c.H, n = Math.max(1, Math.round(s.count)), unit = c.S / 1080;
  if (len <= 0) return null;
  return <g transform={`translate(${s.x * c.W} ${s.y * c.H}) rotate(${s.angle})`} opacity={s.opacity * s.enter}
    stroke={s.color ?? "#ad791d"} fill="none" strokeLinecap="round">
    {Array.from({ length: n }, (_, i) => {
      const y = n === 1 ? 0 : h * (i / (n - 1) - .5);
      return <g key={i} transform={`translate(0 ${y})`}>
        <path d={`M0 0H${len}`} strokeWidth={7 * unit} opacity=".18" />
        <path d={`M0 0H${len}`} strokeWidth={2.5 * unit} strokeDasharray={`${16 * unit} ${13 * unit}`}
          strokeDashoffset={-(c.t * 32 * s.speed + i * 6) * unit} opacity=".72" />
        <path d={`M${len - 9 * unit} ${-6 * unit} ${len} 0 ${len - 9 * unit} ${6 * unit}`} strokeWidth={2.5 * unit} />
      </g>;
    })}
  </g>;
};
