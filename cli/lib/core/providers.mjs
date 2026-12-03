export function providerRegistry(providers) {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  if (byId.size !== providers.length) throw new Error("duplicate provider id");
  return {
    get: (id, capability) => {
      const provider = byId.get(id);
      return provider?.capability === capability ? provider : undefined;
    },
    candidates(capability, request, { preferred = [], fallback = [] } = {}) {
      const ordered = [...new Set([...preferred, ...fallback])];
      return (ordered.length ? ordered.map((id) => byId.get(id)) : providers)
        .filter((provider) => provider?.capability === capability && provider.supports(request));
    },
  };
}
