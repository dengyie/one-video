import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const DEFAULT_ORDER = ["footage", "ai-image", "ai-video"];
const CACHE = "assets/shot-sources";
const available = (file) => {
  try { const stat = statSync(file); return stat.isFile() && stat.size > 0; }
  catch { return false; }
};

export function shotSourceRequests(storyboard, config) {
  const requests = [];
  const errors = [];
  if (config.drawn && config.visualSources) errors.push("visualSources is not available in a drawn project");
  for (const scene of storyboard.scenes) {
    const specs = Array.isArray(scene.shots) ? scene.shots : [];
    for (const [index, shot] of specs.entries()) {
      const spec = shot.visualSource;
      if (!spec) continue;
      const label = `scene "${scene.id}" shots[${index}]`;
      const order = spec.order ?? config.visualSources?.order ?? DEFAULT_ORDER;
      if (config.drawn || scene.type !== "footage") errors.push(`${label}: visualSource requires a footage scene in a non-drawn project`);
      else if (scene.props?.ramp || scene.props?.screen || scene.props?.windows || scene.props?.title?.behind) {
        errors.push(`${label}: visualSource cannot be combined with scene-wide speed ramps, screen inserts or depth effects`);
      } else if (new Set(order).size !== order.length) errors.push(`${label}: visual source order repeats a source`);
      else requests.push({ scene: scene.id, index, label, order, footage: spec.footage ?? scene.props?.asset, prompt: spec.prompt?.trim() });
    }
  }
  const defaultOrder = config.visualSources?.order;
  if (defaultOrder && new Set(defaultOrder).size !== defaultOrder.length) errors.push("visualSources.order repeats a source");
  return { requests, errors };
}

export function createShotSourceResolver({ root, assets, providers, aspect = "16:9" }) {
  const publicDir = join(root, "public");
  const byId = new Map((assets?.items ?? []).map((asset) => [asset.id, asset]));
  const cache = (provider, prompt) => {
    const hash = createHash("sha256").update(JSON.stringify([provider.id, aspect, prompt])).digest("hex");
    const dir = `${CACHE}/${hash}`;
    const id = `shot-source-${hash}`;
    return { id, dir, abs: join(publicDir, dir), provider };
  };
  const read = ({ id, dir, abs, provider }) => {
    try {
      const { file, width, height, author } = JSON.parse(readFileSync(join(abs, "asset.json"), "utf8"));
      const valid = provider.kind === "video" ? file === "assets/media.mp4" : /^assets\/media\.(png|jpg|webp)$/.test(file);
      if (!valid || !available(join(abs, file)) || byId.has(id)) return null;
      return { id, file: `${dir}/${file}`, width, height, author, kind: provider.kind, license: "generated" };
    } catch { return null; }
  };
  const footage = (id) => {
    const asset = byId.get(id);
    if (!asset?.file || !["image", "video"].includes(asset.kind)) return null;
    const path = resolve(publicDir, asset.file);
    return path.startsWith(publicDir + sep) && available(path) ? asset : null;
  };
  const entries = (source, prompt) => prompt ? providers[source].map((provider) => cache(provider, prompt)) : [];

  function lookup(request) {
    for (const source of request.order) {
      const asset = source === "footage" ? footage(request.footage) : entries(source, request.prompt).map(read).find(Boolean);
      if (asset) return { source, asset };
    }
    return null;
  }

  const attempted = new Map();
  async function generate(entry, prompt) {
    if (attempted.has(entry.id)) return attempted.get(entry.id);
    const pending = (async () => {
      if (byId.has(entry.id)) throw new Error(`generated asset id "${entry.id}" is already declared`);
      const cached = read(entry);
      if (cached) return cached;
      const parent = join(publicDir, CACHE);
      mkdirSync(parent, { recursive: true });
      const tmp = mkdtempSync(join(parent, ".prepare-"));
      let keepBackup = false;
      try {
        const dir = join(tmp, "replacement");
        mkdirSync(join(dir, "assets"), { recursive: true });
        const asset = await entry.provider.generate({ prompt, aspect, dir, image: async () => {
          const result = await prepare({ order: ["ai-image"], prompt });
          if (!result.asset) throw new Error(`local animation needs an AI image (${result.failures.join("; ")})`);
          return join(publicDir, result.asset.file);
        } });
        writeFileSync(join(dir, "asset.json"), JSON.stringify(asset) + "\n");
        if (!read({ ...entry, abs: dir })) throw new Error("provider did not produce usable media");
        const ready = read(entry);
        if (ready) return ready;
        const stale = join(tmp, "stale");
        try { renameSync(entry.abs, stale); keepBackup = true; }
        catch (error) { if (error.code !== "ENOENT") throw error; }
        try {
          renameSync(read({ ...entry, abs: stale }) ? stale : dir, entry.abs);
        } catch (error) {
          const winner = read(entry);
          if (winner) { keepBackup = false; return winner; }
          if (keepBackup) {
            try { renameSync(stale, entry.abs); keepBackup = false; }
            catch { throw new Error(`could not replace shot source; previous cache kept at ${stale}`, { cause: error }); }
          }
          throw error;
        }
        keepBackup = false;
        return read(entry);
      } finally { if (!keepBackup) rmSync(tmp, { recursive: true, force: true }); }
    })();
    attempted.set(entry.id, pending);
    return pending;
  }

  async function prepare(request) {
    const failures = [];
    for (const source of request.order) {
      if (source === "footage") {
        const asset = footage(request.footage);
        if (asset) return { source, asset, failures };
        failures.push(request.footage ? `footage "${request.footage}" unavailable` : "no footage specified");
        continue;
      }
      const candidates = entries(source, request.prompt);
      const cached = candidates.map(read).find(Boolean);
      if (cached) return { source, asset: cached, failures };
      if (!request.prompt) failures.push(`${source} needs a prompt`);
      for (const entry of candidates) {
        try { return { source, asset: await generate(entry, request.prompt), failures }; }
        catch (error) { failures.push(`${entry.provider.id}: ${error.message.split("\n")[0]}`); }
      }
    }
    return { failures };
  }

  return { lookup, prepare };
}

export function compileShotSourceTrack(shots, selected, fps, durationInFrames, props) {
  const track = [];
  for (const shot of shots ?? []) {
    const entry = selected.get(shot.k);
    if (!entry) continue;
    const frame = Math.round(shot.t * fps);
    if (frame >= durationInFrames) return `shots[${shot.k}] starts after the last visible frame`;
    if (track.at(-1)?.frame === frame) return `shots[${shot.k}] shares a visual source cut frame with another shot`;
    track.push({ frame, asset: entry.asset.id, source: entry.source });
  }
  if (track[0]?.frame === 0) delete props.asset;
  else if (!props.asset) return `needs props.asset for its opening frames or a visualSource shot at frame zero`;
  props.sourceShots = track;
  return null;
}
