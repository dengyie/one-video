import { issue } from "./issue.mjs";

export function claimSourceGate(intent, research, script) {
  const out = [];
  const report = (msg) => out.push(issue("error", "claim-source", msg));
  const facts = new Map();
  for (const fact of research?.facts ?? []) {
    const group = facts.get(fact.id) ?? [];
    group.push(fact);
    facts.set(fact.id, group);
  }
  const wanted = new Set(intent.keyClaims);
  if (wanted.size !== intent.keyClaims.length) report("plan/intent.json keyClaims contains duplicate fact IDs");
  const used = new Set(script?.scenes.flatMap((scene) => scene.claims ?? []));
  for (const id of wanted) {
    const found = facts.get(id) ?? [];
    if (found.length !== 1) report(`key claim "${id}" needs exactly one fact in plan/research.json (found ${found.length})`);
    else {
      const { scope, source } = found[0];
      if (!scope?.trim()) report(`key claim "${id}" needs a scope (entity, period, and measurement basis)`);
      if (!source.title.trim() || !source.locator?.trim()) report(`key claim "${id}" needs a source title and locator (page, section, or table row)`);
    }
    if (script && !used.has(id)) report(`key claim "${id}" is not linked by any scene's claims in plan/script.json`);
  }
  return out;
}

export function claimEvidenceGate(intent, script, storyboard) {
  const out = [];
  const report = (msg) => out.push(issue("error", "claim-evidence", msg));
  const wanted = new Set(intent.keyClaims);
  const scenes = new Map(script.scenes.map((scene) => [scene.id, scene]));
  const covered = new Map();
  for (const scene of storyboard.scenes) {
    const expected = new Set(scenes.get(scene.id)?.claims ?? []);
    if (!Array.isArray(scene.shots)) continue;
    for (const [i, shot] of scene.shots.entries()) for (const binding of shot.evidence ?? []) {
      if (!wanted.has(binding.claim) || !expected.has(binding.claim)) {
        report(`scene "${scene.id}" shots[${i}] evidence "${binding.claim}" must be a key claim linked by this script scene`);
        continue;
      }
      const shown = covered.get(scene.id) ?? new Set();
      shown.add(binding.claim);
      covered.set(scene.id, shown);
    }
  }
  for (const scene of script.scenes) for (const id of new Set(scene.claims)) {
    if (wanted.has(id) && !covered.get(scene.id)?.has(id)) report(`scene "${scene.id}" key claim "${id}" needs evidence on an authored storyboard shot`);
  }
  return out;
}
