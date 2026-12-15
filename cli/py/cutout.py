import argparse
from statistics import median

from PIL import Image, ImageChops, ImageDraw, ImageOps


def flat_alpha(rgb, tolerance):
    w, h = rgb.size
    edge = [rgb.getpixel((x, y)) for y in (0, h - 1) for x in range(w)]
    edge += [rgb.getpixel((x, y)) for x in (0, w - 1) for y in range(1, h - 1)]
    bg = tuple(round(median(channel)) for channel in zip(*edge))
    if sum(max(abs(a - b) for a, b in zip(pixel, bg)) <= tolerance for pixel in edge) * 2 <= len(edge):
        raise ValueError("no dominant flat border; provide a local U²-Net model with --model")
    r, g, b = ImageChops.difference(rgb, Image.new("RGB", rgb.size, bg)).split()
    close = ImageChops.lighter(ImageChops.lighter(r, g), b).point(
        [0 if n <= tolerance else 255 for n in range(256)]
    )
    padded = ImageOps.expand(close, border=1, fill=0)
    ImageDraw.floodfill(padded, (0, 0), 128)
    return padded.crop((1, 1, w + 1, h + 1)).point([0 if n == 128 else 255 for n in range(256)])


def model_alpha(rgb, model):
    import numpy as np
    import onnxruntime as ort

    session = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    inp = session.get_inputs()[0]
    pixels = np.asarray(rgb.resize((320, 320), Image.Resampling.BILINEAR), dtype=np.float32)
    pixels /= max(1, pixels.max())
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    tensor = ((pixels - mean) / std).transpose(2, 0, 1)[None, ...]
    mask = session.run(None, {inp.name: tensor})[0][0, 0]
    lo, hi = mask.min(), mask.max()
    if not np.isfinite(mask).all() or hi <= lo:
        raise ValueError("the model did not find a subject")
    alpha = np.rint((mask - lo) / (hi - lo) * 255).astype(np.uint8)
    return Image.fromarray(alpha).resize(rgb.size, Image.Resampling.LANCZOS).point(
        [0 if n < 8 else n for n in range(256)]
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("output")
    parser.add_argument("--tolerance", type=int, required=True)
    parser.add_argument("--model")
    args = parser.parse_args()
    with Image.open(args.source) as im:
        image = ImageOps.exif_transpose(im).convert("RGBA")
    alpha = image.getchannel("A")
    lo, hi = alpha.getextrema()
    min_foreground = 1 if lo == 0 else 128
    if lo > 32:
        rgb = image.convert("RGB")
        alpha = model_alpha(rgb, args.model) if args.model else flat_alpha(rgb, args.tolerance)
        lo, hi = alpha.getextrema()
    if lo > 32 or hi < min_foreground:
        raise ValueError("no usable foreground and transparent background; review the source or change the cutout method")
    image.putalpha(alpha)
    ImageOps.expand(image.crop(alpha.getbbox()), border=1, fill=(0, 0, 0, 0)).save(args.output, format="PNG")


if __name__ == "__main__":
    try:
        main()
    except (ImportError, OSError, ValueError) as error:
        raise SystemExit(f"cutout: {error}") from None
