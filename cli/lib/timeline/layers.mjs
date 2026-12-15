import { resolveWhen } from "./cues.mjs";
import { clampT, r3 } from "./util.mjs";
import { backgroundDepth } from "../../../shared/background-motion.mjs";

export function compileLayers(layers, ctx, errors, where, warnings = []) {
  if (!layers) return layers;
  const authoredDepth = layers.background?.depth;
  const depth = backgroundDepth(authoredDepth);
  if (authoredDepth > depth) warnings.push(`${where}: background depth ${authoredDepth} capped at ${depth}`);
  const background = { ...layers.background, depth };
  if (!layers.fx?.effects) return { ...layers, background };
  const ids = new Set();
  const effects = layers.fx.effects.flatMap(({ at, cue, snap, ...effect }) => {
    const label = `${where}: effect "${effect.id}"`;
    if (ids.has(effect.id)) { errors.push(`${label}: duplicate id`); return []; }
    ids.add(effect.id);
    if (effect.heading !== undefined && effect.kind !== "streak") errors.push(`${label}: heading requires a streak`);
    if (at !== undefined && cue !== undefined) { errors.push(`${label}: use either at or cue`); return []; }
    const resolved = resolveWhen({ at, cue }, ctx);
    if (resolved.error) { errors.push(`${label}: ${resolved.error}`); return []; }
    const local = clampT(resolved.t, ctx.duration);
    const anchored = at !== undefined || cue !== undefined;
    const t = anchored && snap !== false && !(at && typeof at === "object" && "beat" in at)
      ? ctx.snapTime?.(local) ?? local : local;
    return [{ ...effect, t: r3(t) }];
  });
  return { ...layers, background, fx: { ...layers.fx, effects } };
}
