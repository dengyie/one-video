import { existsSync } from "node:fs";
import { ensureMusicBeats, prepareMusic, prepareProvidedPlayback } from "../audio/music.mjs";
import { requireFreeRoute } from "../core/production.mjs";
import { prepareCatalogMusic } from "../library/music.mjs";
import { checkProject } from "../review/check.mjs";
import { prepareSfx } from "../timeline/sfx.mjs";

export async function prepareSoundtrack(project, { names, force, preset, duration, context }) {
  const { music } = project.config;
  const pre = checkProject(project);
  prepareSfx(project, { names, force, reserve: true }, pre);
  if (music?.track && music.enabled !== false) await prepareCatalogMusic(project, { force, context });
  else {
    if (music?.enabled !== false && music?.file && music.url && (force || !existsSync(project.p("public", music.file)))) {
      requireFreeRoute(context, "unknown", `music ${music.file} download`);
    }
    await prepareMusic(project, { force, preset, duration }, pre);
  }
}

// Beat grid for shot snapping; synthesized music writes its own, a provided track is analysed once.
export async function prepareRenderBeats(project, { context, log }) {
  if (await prepareCatalogMusic(project, { context })) return;
  await prepareProvidedPlayback(project.root, project.config.music);
  const b = await ensureMusicBeats(project.root, project.config.music);
  if (b) log(`beats: ~${b.bpm} BPM (${b.source})`);
}
