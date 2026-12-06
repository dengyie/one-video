import json
import re
import sys
import wave
from pathlib import Path

import numpy as np


MODEL = "facebook/musicgen-small"
REVISION = "4c8334b02c6ec4e8664a91979669a501ec497792"
RUNTIME_DEPS = "torch-2.6.0+cpu/transformers-4.48.3/numpy-1.26.4"
RUNTIME = f"{RUNTIME_DEPS}/fbgemm-int8-pcm-headroom-v2"
LEGACY_RUNTIME = f"{RUNTIME_DEPS}/fbgemm-int8-v1"
PCM_PEAK = 10 ** (-1 / 20)


def encode_pcm16(samples, runtime):
    if runtime == LEGACY_RUNTIME:
        return np.rint(samples * 32768).clip(-32768, 32767).astype("<i2")
    if runtime != RUNTIME:
        raise ValueError(f"unsupported MusicGen runtime: {runtime}")
    peak = float(np.max(np.abs(samples)))
    if not np.isfinite(peak) or peak <= 0:
        raise ValueError("MusicGen returned silent or non-finite audio")
    gain = min(1, PCM_PEAK / peak)
    return np.rint(samples * (gain * 32768)).astype("<i2")


def generate(items, dest):
    import torch
    from transformers import AutoProcessor, MusicgenForConditionalGeneration, __version__ as transformers_version

    installed = f"torch-{torch.__version__}/transformers-{transformers_version}/numpy-{np.__version__}"
    if installed != RUNTIME_DEPS:
        raise RuntimeError(f"expected {RUNTIME_DEPS}; install requirements-musicgen.txt (found {installed})")
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    torch.use_deterministic_algorithms(True)
    torch.backends.quantized.engine = "fbgemm"
    processor = AutoProcessor.from_pretrained(MODEL, revision=REVISION)
    model = MusicgenForConditionalGeneration.from_pretrained(
        MODEL, revision=REVISION, use_safetensors=True, low_cpu_mem_usage=True,
    ).eval()
    torch.ao.quantization.quantize_dynamic(model.decoder, {torch.nn.Linear}, torch.qint8, inplace=True)
    sample_rate = model.config.audio_encoder.sampling_rate
    dest.mkdir(parents=True, exist_ok=True)
    for item in items:
        track, recipe = item["id"], item["generation"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", track):
            raise ValueError(f"invalid track ID: {track}")
        if (recipe["model"], recipe["revision"]) != (MODEL, REVISION) or recipe["runtime"] not in (RUNTIME, LEGACY_RUNTIME):
            raise ValueError(f"unsupported MusicGen recipe for {track}")
        output = dest / f"{track}.wav"
        if output.exists():
            raise FileExistsError(output)
        print(f"generating {track}", flush=True)
        inputs = processor(text=[recipe["prompt"]], padding=True, return_tensors="pt")
        torch.manual_seed(recipe["seed"])
        with torch.inference_mode():
            pcm = model.generate(**inputs, **recipe["params"])[0, 0].cpu().numpy()
        pcm = encode_pcm16(pcm, recipe["runtime"])
        staging = output.with_suffix(".part")
        with wave.open(str(staging), "wb") as wav:
            wav.setparams((1, 2, sample_rate, 0, "NONE", "not compressed"))
            wav.writeframes(pcm.tobytes())
        staging.replace(output)
        print(f"saved {track} ({len(pcm) / sample_rate:.2f}s)", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: musicgen.py RECIPES.json OUTPUT_DIR")
    generate(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")), Path(sys.argv[2]))
