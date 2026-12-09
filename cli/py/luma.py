#!/usr/bin/env python3
"""Coarse luma grids (32 wide, source aspect) for text legibility checks.

  luma.py IMAGE OUT.json [--rgb]                 one image
  luma.py FRAMES_DIR OUT.json --step N [--rgb]   every Nth frame of a JPEG sequence (0001.jpg…)

Writes {"w", "h", "step", "frames": [base64 of w*h bytes, …]}; --rgb adds
"rgbFrames" (packed RGB). Needs Pillow. Run by `onevideo depth`."""
import base64
import io
import json
import os
import sys

from PIL import Image

W = 32


def rgb_image(img):
    rgb = img.convert("RGB")
    profile = img.info.get("icc_profile")
    if profile:
        from PIL import ImageCms

        try:
            return ImageCms.profileToProfile(rgb, io.BytesIO(profile), ImageCms.createProfile("sRGB"))
        except ImageCms.PyCMSError:
            pass
    return rgb


def grid_bytes(img, h):
    return base64.b64encode(img.resize((W, h), Image.BOX).tobytes()).decode("ascii")


def main(argv):
    if len(argv) < 2:
        sys.exit(__doc__)
    src, out = argv[:2]
    step = int(argv[argv.index("--step") + 1]) if "--step" in argv else 2
    files = [src] if os.path.isfile(src) else [os.path.join(src, f) for f in sorted(f for f in os.listdir(src) if f.endswith(".jpg"))][::step]
    frames, rgb_frames, h = [], [], 1
    with_rgb = "--rgb" in argv
    for f in files:
        with Image.open(f) as img:
            h = max(1, round(W * img.height / img.width))
            frames.append(grid_bytes(img.convert("L"), h))
            if with_rgb:
                rgb_frames.append(grid_bytes(rgb_image(img), h))
    data = {"w": W, "h": h, "step": 1 if os.path.isfile(src) else step, "frames": frames}
    if with_rgb:
        data["rgbFrames"] = rgb_frames
    with open(out, "w") as fh:
        json.dump(data, fh)
    print(json.dumps({"out": out, "frames": len(frames)}))


if __name__ == "__main__":
    main(sys.argv[1:])
