import { pool, request, requireApiKey } from "../core/http.mjs";
import { fishRelayCost, meteredRequest } from "../core/costs.mjs";
import { providerRegistry } from "../core/providers.mjs";
import { parseWav } from "../audio/wav.mjs";
import { FISH_MODEL, FISH_MODELS, FISH_PROVIDER, FISH_RELAY_PROVIDER, normalizeStreamingWav, synthesizeFish, synthesizeFishRelay } from "./fish.mjs";
import { QWEN3_PROVIDER, synthesizeQwen3 } from "./qwen3.mjs";

export class TtsUnavailable extends Error {
  constructor(model) {
    super(`TTS model "${model}" is unavailable (HTTP 503 after retries)`);
    this.model = model;
  }
}

// The chat request for one synthesis: the style (or speaker description) is the user
// turn, the text the assistant turn. Voice design itself takes no voice.
export function chatRequest(speak, t) {
  const messages = [{ role: "assistant", content: speak }];
  if (t.style ?? t.instructions) messages.unshift({ role: "user", content: t.style ?? t.instructions });
  const audio = t.design === true ? { format: "wav" } : { format: "wav", voice: t.refData ?? t.voice };
  return { model: t.model, messages, audio, stream: false };
}

const requestOptions = (json, key) => ({ method: "POST", json, key, timeoutSec: 240, retries: 3 });

const PROVIDERS = {
  async chat(speak, t, key, base, send) {
    const res = await send(`${base}/chat/completions`, requestOptions(chatRequest(speak, t), key));
    let data;
    try { data = JSON.parse(res.body.toString()).choices?.[0]?.message?.audio?.data; } catch { /* reported below */ }
    if (!data) throw new Error(`TTS chat response has no audio: ${res.body.subarray(0, 200).toString()}`);
    return Buffer.from(data, "base64");
  },
  async speech(speak, t, key, base, send) {
    const json = { model: t.model, input: speak, voice: t.voice, response_format: "wav" };
    if (t.speed) json.speed = t.speed;
    if (t.instructions ?? t.style) json.instructions = t.instructions ?? t.style;
    return (await send(`${base}/audio/speech`, requestOptions(json, key))).body;
  },
};

export async function synthesize(speak, t, key, send = request) {
  const provider = Object.hasOwn(PROVIDERS, t.protocol) ? PROVIDERS[t.protocol] : PROVIDERS.speech;
  let wav;
  try {
    wav = await provider(speak, t, key, t.baseUrl.replace(/\/$/, ""), send);
  } catch (error) {
    if (error.status === 503) throw new TtsUnavailable(t.model);
    throw error;
  }
  return validatedWav(wav);
}

function validatedWav(wav) {
  if (wav.subarray(0, 4).toString() !== "RIFF") throw new Error("TTS returned non-WAV data");
  wav = normalizeStreamingWav(wav);
  parseWav(wav, { strict: true }); // fail fast on a truncated file
  return wav;
}

export const VOICE_PROVIDERS = {
  [FISH_PROVIDER]: (texts, t, _reference, costs, onClip) => synthesizeFish(texts, t, meteredRequest(t.model === FISH_MODEL ? null : costs, "tts", request), onClip),
  [FISH_RELAY_PROVIDER]: (texts, t, _reference, costs, onClip) => synthesizeFishRelay(texts, t, meteredRequest(costs, "tts", request), onClip),
  mango: async (texts, t, reference, costs, onClip) => {
    const key = requireApiKey(t.keyEnv, t.baseUrl);
    const refData = t.voiceTag ? await reference(key) : undefined;
    const send = meteredRequest(costs, "tts", request);
    return pool(texts, t.concurrency, async (text, index) => {
      const clip = await synthesize(text, { ...t, refData }, key, send);
      await onClip?.(clip, index);
      return clip;
    });
  },
  [QWEN3_PROVIDER]: async (texts, t, _reference, _costs, onClip) => {
    const clips = await synthesizeQwen3(texts, t);
    for (const [i, clip] of clips.entries()) {
      const valid = validatedWav(clip);
      await onClip?.(valid, i);
      clips[i] = valid;
    }
    return clips;
  },
};

export const voiceProviders = providerRegistry([
  { id: FISH_PROVIDER, supports: (t) => FISH_MODELS.includes(t.model), cost: (t) => t.model === FISH_MODEL ? "free" : "paid" },
  { id: FISH_RELAY_PROVIDER, supports: (t) => FISH_MODELS.includes(t.model), cost: (t) => fishRelayCost(t.model) },
  { id: "mango", supports: () => true, cost: () => "paid" },
  { id: QWEN3_PROVIDER, supports: (t) => Boolean(t.referenceWav), cost: () => "free" },
].map((provider) => ({
  ...provider,
  capability: "tts",
  run: (...args) => VOICE_PROVIDERS[provider.id](...args),
})));
