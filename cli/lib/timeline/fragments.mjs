import { collectAssetRefs } from "../assets/compile.mjs";
import { paceOf, revealAt } from "../../../shared/reveal.mjs";
import { r3 } from "./util.mjs";

const FRAGMENTS = new Map([
  ["paper-explainer", { style: "bright-paper", styleClass: "pure-code", group: "pieces", motion: "page" }],
  ["collage", { style: "playful-collage", styleClass: "code-plus-footage", group: "pieces", motion: "page" }],
  ["data-animation", { style: "bright-play", styleClass: "pure-code", group: "series", motion: "still" }],
]);

export const fragmentDef = (type) => FRAGMENTS.get(type);

export function compileFragment(scene, props, { assetById, config, cues, duration, theme, align, errors }) {
  const { styleClass, group } = fragmentDef(scene.type);
  const where = `scene "${scene.id}" (${scene.type})`;
  if (styleClass === "pure-code") {
    if (collectAssetRefs(scene).size || scene.background === "media") errors.push(`${where}: pure-code fragments cannot use media`);
  } else {
    if (config.drawn) errors.push(`${where}: collage cannot be used in a drawn project`);
    for (const { asset } of props[group] ?? []) {
      const entry = assetById.get(asset);
      if (entry && entry.kind !== "image" && entry.kind !== "video") errors.push(`${where}: asset "${asset}" must be image or video`);
    }
  }
  if (!Array.isArray(props[group])) return;
  const pace = paceOf(theme.motion?.pace);
  props[group] = props[group].map(({ cue, ...item }, i, list) => {
    if (cue && !Object.hasOwn(cues, cue)) errors.push(`${where}: unknown cue "${cue}"`);
    const t = revealAt({ cues, duration }, pace, i, list.length, cue && Object.hasOwn(cues, cue) ? cue : undefined);
    const start = Math.min(t, Math.max(0, duration - 0.1));
    return { ...item, t: r3(align?.(start, "motion") ?? start) };
  });
}
