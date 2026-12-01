import json
import sys
from pathlib import Path

try:
    import soundfile as sf
    import torch
    from huggingface_hub import snapshot_download
    from qwen_tts import Qwen3TTSModel
except (ImportError, OSError) as error:
    print(error, file=sys.stderr)
    sys.exit(2)


def main():
    request = Path(sys.argv[1])
    data = json.loads(request.read_text(encoding="utf-8"))
    device = data["device"]
    if device == "cpu":
        torch.set_num_threads(min(4, torch.get_num_threads()))
    snapshot = snapshot_download(data["model"], revision=data["revision"])
    model = Qwen3TTSModel.from_pretrained(
        snapshot, device_map=device,
        dtype=torch.float32 if device == "cpu" else torch.bfloat16,
        attn_implementation="sdpa",
    )
    audio, rate = sf.read(request.with_name("reference.wav"), dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    prompt = model.create_voice_clone_prompt(ref_audio=(audio, rate), ref_text=data["refText"])
    for i, text in enumerate(data["texts"]):
        clips, rate = model.generate_voice_clone(
            text=text, language="Auto", voice_clone_prompt=prompt, do_sample=False,
        )
        sf.write(request.with_name(f"{i}.wav"), clips[0], rate, subtype="PCM_16")


if __name__ == "__main__":
    main()
