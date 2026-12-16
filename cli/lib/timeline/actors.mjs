import { resolveWhen } from "./cues.mjs";
import { clampT, r3 } from "./util.mjs";

const kinds = {
  walk: "character", hop: "character", look: "character", point: "character", react: "character", emote: "character",
  wave: "character", nod: "character", shrug: "character",
  draw: "icon", count: "badge",
};
const shapes = { character: ["sprout", "spark"], prop: ["orb", "heart", "star"], icon: ["bolt", "heart", "star", "check"] };

export function compileActors(actors, ctx, errors, where) {
  const byId = new Map();
  for (const a of actors) {
    if (byId.has(a.id)) errors.push(`${where}: duplicate actor "${a.id}"`);
    byId.set(a.id, a);
  }
  return actors.map((a) => {
    const label = `${where} actor "${a.id}"`;
    if (a.shape && !shapes[a.kind]?.includes(a.shape)) errors.push(`${label}: shape "${a.shape}" is not available for ${a.kind}`);
    if (a.lipSync !== undefined && a.kind !== "character") errors.push(`${label}: lipSync requires a character actor`);
    if (a.parent && a.space) errors.push(`${label}: only a root actor may specify space`);
    const seen = new Set([a.id]);
    for (let parent = a.parent; parent; parent = byId.get(parent).parent) {
      if (seen.has(parent)) { errors.push(`${label}: actor parenting cycle at "${parent}"`); break; }
      if (!byId.has(parent)) { errors.push(`${label}: unknown parent actor "${parent}"`); break; }
      seen.add(parent);
    }
    const actions = (a.actions ?? []).map(({ at, cue, offset, snap, ...action }, i) => {
      const name = `${label} action ${i + 1} (${action.type})`;
      if (kinds[action.type] && a.kind !== kinds[action.type]) errors.push(`${name}: requires a ${kinds[action.type]} actor`);
      if (action.type === "emote" && !action.expression) errors.push(`${name}: requires an expression`);
      if (action.type !== "emote" && action.expression !== undefined) errors.push(`${name}: expression requires emote`);
      if (at !== undefined && cue !== undefined) errors.push(`${name}: use either at or cue, not both`);
      const result = resolveWhen({ at, cue, offset }, ctx);
      if (result.error) { errors.push(`${name}: ${result.error}`); return { ...action, t: 0 }; }
      let t = clampT(result.t, ctx.duration);
      const authored = at !== undefined || cue !== undefined;
      const explicitBeat = typeof at === "object" && at.beat !== undefined;
      if (authored && ctx.snap && ctx.snapTime && snap !== false && !explicitBeat) t = ctx.snapTime(t);
      return { ...action, t: r3(t) };
    }).sort((a, b) => a.t - b.t);
    return { ...a, actions };
  });
}
