import { createShotSourceResolver, shotSourceRequests } from "../assets/shot-sources.mjs";
import { shotSourceProviders } from "../assets/shot-source-providers.mjs";

export function resolveTimelineSources({ root, storyboard, config, assets }) {
  const { requests, errors } = shotSourceRequests(storyboard, config);
  const selectedSources = new Map();
  const candidates = new Set(requests.map((request) => request.footage).filter(Boolean));
  if (errors.length || !requests.length) return { selectedSources, assets, candidates, errors };

  const resolver = createShotSourceResolver({ root, assets, aspect: config.aspect, providers: shotSourceProviders(config) });
  const selectedAssets = new Map((assets?.items ?? []).map((asset) => [asset.id, asset]));
  for (const request of requests) {
    const selected = resolver.lookup(request);
    if (!selected) {
      errors.push(`${request.label}: no visual source available (${request.order.join(" → ")}); check local footage or run: onevideo assets shot-sources`);
      continue;
    }
    if (!selectedSources.has(request.scene)) selectedSources.set(request.scene, new Map());
    selectedSources.get(request.scene).set(request.index, selected);
    selectedAssets.set(selected.asset.id, selected.asset);
  }
  return { selectedSources, assets: { items: [...selectedAssets.values()] }, candidates, errors };
}
