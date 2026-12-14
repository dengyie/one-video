import { UserError } from "../core/project.mjs";
import { upstreamAssetPath } from "../core/upstream-state.mjs";
import { normalizeForMatch, zhFactText } from "../core/text.mjs";
import { parseCandidate, statCardValue } from "./index.mjs";

function statCard(fact, cue, cues, narration) {
  const { value, format } = statCardValue(fact);
  const spokenValue = zhFactText(`${fact.value}${fact.unit}`);
  const phrase = [`为约${spokenValue}`, `为${spokenValue}`].find((text) => {
    const needle = normalizeForMatch(text);
    const first = narration.indexOf(needle);
    return first > narration.indexOf(normalizeForMatch(cues[cue])) && narration.lastIndexOf(needle) === first;
  });
  const noteCue = `${cue}-scope`;
  const showNoteOnCue = phrase && !Object.hasOwn(cues, noteCue);
  if (showNoteOnCue) cues[noteCue] = phrase;
  return { value, from: value, label: zhFactText(fact.claim), note: zhFactText(fact.scope), cue, format,
    ...(showNoteOnCue && { noteCue }) };
}

export function materializeStoryboard({ script, research, shots, shotPlanSha256, assets }, bytes, media) {
  const selection = parseCandidate("storyboard-selection", bytes);
  if (selection.shotPlanSha256 !== shotPlanSha256) throw new UserError("storyboard selection targets a different shot plan");
  if (selection.scenes.length !== shots.scenes.length || shots.scenes.some(({ id }, i) => id !== selection.scenes[i].id)) {
    throw new UserError("storyboard selection must name each shot-plan scene in order");
  }
  const facts = new Map(research.facts.map((fact) => [fact.id, fact]));
  const scenes = shots.scenes.map((scene, i) => {
    const choice = selection.scenes[i];
    const fail = (reason) => { throw new UserError(`scene "${scene.id}": ${reason}`); };
    const eligibleFallback = scene.sceneType === "media" && choice.type === "title" &&
      scene.shots.every((shot) => shot.assetNeed.codeFallback === "title");
    if (choice.type !== scene.sceneType && !eligibleFallback) fail("selected scene type cannot be projected from this shot plan");
    const cues = Object.fromEntries(scene.shots.map((shot) => [shot.id, shot.cue]));
    const bindings = scene.shots.flatMap((shot) => shot.evidence.map(({ factId }) => ({ fact: facts.get(factId), cue: shot.id })));
    const type = choice.type;
    let props;
    if (type === "media") {
      const found = assets.items.filter(({ id }) => id === choice.assetId);
      const asset = found[0];
      const path = upstreamAssetPath(asset?.file);
      if (found.length !== 1 || !path || !asset.license?.trim() || !Object.hasOwn(media, path) ||
          asset.fallback || asset.clipPick?.fits === false || scene.shots.some(({ assetNeed }) => assetNeed.kind !== asset.kind)) {
        fail(`asset "${choice.assetId}" is not an available approved match; choose another asset or a listed code fallback`);
      }
      if (scene.shots.some(({ framing }) => framing === "detail") && [choice.fit, choice.portraitFit].includes("contain")) {
        fail("detail framing cannot preserve the whole asset with contain fit");
      }
      props = { asset: asset.id, fit: choice.fit, portraitFit: choice.portraitFit, caption: "非事实示意", muted: true };
    } else if (type === "stat-cards") {
      const written = script.scenes[i];
      const narration = normalizeForMatch(written.lines?.map((line) => typeof line === "string" ? line : line.text).join("") ?? written.narration ?? "");
      props = { cards: bindings.map(({ fact, cue }) => statCard(fact, cue, cues, narration)) };
    } else if (type === "bullets") {
      props = { items: bindings.map(({ fact, cue }) => ({ text: zhFactText(fact.claim), note: zhFactText(fact.scope), cue })) };
    } else {
      props = { title: script.title, kicker: "非事实示意" };
    }
    return { id: scene.id, type, props, cues, shots: scene.shots.map((shot) => ({
      cue: shot.id, zoom: type === "media" && shot.framing === "detail" ? 1.08 : 1,
      ...(shot.pace === "cut" && { cut: true }),
      ...(shot.evidence.length && { evidence: shot.evidence.map(({ factId, display }) => {
        const fact = facts.get(factId);
        const content = display === "value" ? `${fact.value}${fact.unit}：${fact.claim}` : fact.claim;
        return { claim: factId, shows: `${content}（${fact.scope}；${fact.source.title}，${fact.source.locator}）` };
      }) }),
    })) };
  });
  return { scenes };
}
