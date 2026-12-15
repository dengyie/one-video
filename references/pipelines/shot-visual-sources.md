# Shot visual sources (code + footage)

The footage scene can select media for individual entries in its existing camera shot track. Pure-code projects (`drawn`, including graphics) cannot opt in. The render engine receives local assets only and doesn't know how a provider works.

## Authoring

Set `visualSources.order` in `onevideo.json` to set the project default. In a footage scene, set `visualSource` on each shot that should resolve media. It accepts `footage` (an asset ID; defaults to `props.asset`), `prompt` (for generated sources), and `order` (overrides the project order). The built-in order is `["footage", "ai-image", "ai-video"]`. A singleton order selects just that source. Unmarked camera cues don't change media. A source change cuts at the resolved shot time and starts that source at its beginning.

Keep an ordinary `props.asset` for the opening until the first source cut, or start with a resolved source at frame zero. Existing footage scenes with no source selections are unchanged.

## Preparation and rendering

1. Run `onevideo assets shot-sources` after fetching any authored footage. This is the only command that calls generation providers. Missing or failed candidates advance to the next source; an exhausted shot reports its scene and shot index.
2. Run `onevideo validate` and render as usual. Validation and compilation read files and cached results, never the network. If a required source is unavailable, prepare it before rendering.
3. Keep the generated media in `public/assets/shot-sources/` with the project to reproduce the cut. Cache identities include the prompt and provider settings; editing the prompt selects a new cache entry. Provider credentials are environment-only.

The image adapter uses the relay's OpenAI-compatible image endpoint (gpt-image-2; `OPENPET_IMAGE_API_KEY` or the standard relay key). The default `visualSources.videoProvider: "relay"` tries the existing relay video adapter (Grok Imagine) when uncached, then a local video adapter. Set `"local"` to skip the relay video request. The local adapter uses system FFmpeg (with the `zoompan` filter) to animate an AI still with a subtle push-in; it is image animation, not an external text-to-video model. The preparation log identifies the chosen model or local animation. Alternate-aspect renders reuse the main cut's source cache.

Provider code lives in the CLI. The compiled timeline carries frame-indexed local asset IDs to the existing footage scene. Speed ramps, tracked screen inserts and scene-wide depth effects remain available for single-asset footage scenes, not for source tracks.
