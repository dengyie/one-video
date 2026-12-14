import { createHash } from "node:crypto";
import { normalizeLicense } from "./license.mjs";
import { UserError } from "./project.mjs";
import { validateNamed } from "./schema.mjs";

export const MATERIALS = "plan/materials.json";

export function materialUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new UserError("invalid material URL"); }
  if (!/^https?:\/\//.test(value) || url.username || url.password || /[\\\s\u0000-\u001f]/u.test(value)) {
    throw new UserError("material URLs must be HTTP(S) without credentials");
  }
  return url.href;
}

export function parseMaterials(bytes) {
  if (!bytes) throw new UserError(`missing ${MATERIALS}; run onevideo upstream materials run --import <file>`);
  if (bytes.length > 1024 * 1024) throw new UserError("material manifest exceeds 1 MiB");
  let manifest;
  try { manifest = JSON.parse(bytes.toString()); } catch { throw new UserError(`invalid JSON in ${MATERIALS}`); }
  const [invalid] = validateNamed("materials", manifest);
  if (invalid) throw new UserError(`invalid ${MATERIALS}: ${invalid}`);
  if (new Set(manifest.sources.map(({ id }) => id)).size !== manifest.sources.length) {
    throw new UserError("material IDs must be unique");
  }
  const urls = new Set();
  for (const { url, mediaUrl } of manifest.sources) {
    const canonical = materialUrl(url);
    if (urls.has(canonical)) throw new UserError("material source URLs must be unique");
    urls.add(canonical);
    if (mediaUrl) materialUrl(mediaUrl);
  }
  return manifest;
}

export function materialSources(manifest, sources) {
  const collected = new Map(manifest.sources.map((source) => [materialUrl(source.url), source]));
  return new Map(sources.map(({ id, url }) => {
    const material = collected.get(materialUrl(url));
    if (!material) throw new UserError(`source "${id}" is not in ${MATERIALS}: ${url}`);
    return [id, material];
  }));
}

export async function searchMaterials(query, search) {
  const { results, errors } = await search(query, { kind: "image", providers: ["wikimedia", "openverse"], limit: 8 });
  const sources = results.filter(({ source, license }) => source && normalizeLicense(license)).map(({ source, url, title, license, author }) => ({
    id: "image-" + createHash("sha256").update(source).digest("hex").slice(0, 16),
    type: "image", title: title?.trim() || source, url: source, ...(url && { mediaUrl: url }),
    license, attribution: author?.trim() || "Check source page for creator credit",
    notes: "Search candidate; verify subject, creator credit and reuse terms before editing.",
  }));
  return { sources, errors };
}
