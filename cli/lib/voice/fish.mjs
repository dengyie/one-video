import { FISH_KEY_ENV, pool, PUBLIC_API_BASE, request } from "../core/http.mjs";
import { UserError } from "../core/project.mjs";
import { parseWav } from "../audio/wav.mjs";

export const FISH_PROVIDER = "fish-s3";
export const FISH_RELAY_PROVIDER = "fish-s3-relay";
export const FISH_RELAY_BASE = PUBLIC_API_BASE;
export const FISH_MODEL = "s3-pro-free";
export const FISH_MODELS = [FISH_MODEL, "s3-pro"];
export const FISH_LEGACY_DEFAULT_VOICE = "6ce7ea8ada884bf3889fa7c7fb206691";
export const FISH_VOICE_PRESETS = Object.freeze({
  female: "048222d36be842f199ec8ac71993dce4",
  "female-backup": "a6919549875543e5ad584e9860a63623",
  male: "09f2e5951ea543319af82e7d2219a92c",
  "male-backup": "830a0ce606794c01bfff33971aeab632",
});
export const FISH_VOICE = FISH_VOICE_PRESETS.female;
const ENDPOINT = "https://api.fish.audio/v1/tts";
const STREAM_RIFF_SIZE = 0xffffff24;
const STREAM_DATA_SIZE = 0xffffff00;

export function normalizeStreamingWav(body) {
  if (body.length >= 12 && body.toString("ascii", 0, 4) === "RIFF" &&
      body.toString("ascii", 8, 12) === "WAVE" && body.readUInt32LE(4) === STREAM_RIFF_SIZE) {
    for (let off = 12; off + 8 <= body.length;) {
      const size = body.readUInt32LE(off + 4);
      if (body.toString("ascii", off, off + 4) === "data") {
        if (size === STREAM_DATA_SIZE) {
          body = Buffer.from(body);
          body.writeUInt32LE(body.length - 8, 4);
          body.writeUInt32LE(body.length - off - 8, off + 4);
        }
        break;
      }
      off += 8 + size + (size % 2);
    }
  }
  return body;
}

function fishWav(body) {
  body = normalizeStreamingWav(body);
  const { samples, sampleRate, channels } = parseWav(body, { strict: true });
  if (!samples.length || !sampleRate || !channels || samples.length % channels) {
    throw new Error("Fish Audio returned empty or incomplete WAV audio");
  }
  return body;
}

export async function synthesizeFish(texts, t, send = request, onClip) {
  const key = process.env[FISH_KEY_ENV];
  if (!key?.trim()) throw new Error("Fish Audio API key missing: set FISH_AUDIO_API_KEY");
  return pool(texts, t.concurrency, async (text, index) => {
    let response;
    try {
      response = await send(ENDPOINT, {
        method: "POST", key, timeoutSec: 60, retries: 1, followRedirects: false, headers: { model: t.model },
        json: { text, reference_id: t.referenceId, format: "wav", sample_rate: t.sampleRate, latency: "normal",
          ...(t.speed !== undefined && { prosody: { speed: t.speed } }) },
      });
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new Error(error.status ? `Fish Audio TTS failed (HTTP ${error.status})` : "Fish Audio TTS request failed");
    }
    const wav = fishWav(response.body);
    await onClip?.(wav, index);
    return wav;
  });
}

export async function synthesizeFishRelay(texts, t, send = request, onClip) {
  const key = process.env.MANGO_API_KEY;
  if (!key?.trim()) throw new Error("Fish relay API key missing: set MANGO_API_KEY");
  return pool(texts, t.concurrency, async (input, index) => {
    let response;
    try {
      response = await send(`${FISH_RELAY_BASE}/audio/speech`, {
        method: "POST", key, timeoutSec: 60, retries: 0, followRedirects: false, metered: true,
        json: { model: t.model, input, voice: t.referenceId, response_format: "wav",
          ...(t.speed !== undefined && { speed: t.speed }) },
      });
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new Error(error.status ? `Fish relay TTS failed (HTTP ${error.status})` : "Fish relay TTS request failed");
    }
    const wav = fishWav(response.body);
    await onClip?.(wav, index);
    return wav;
  });
}
