import argparse
import hashlib
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont


parser = argparse.ArgumentParser()
parser.add_argument("root", type=Path)
parser.add_argument("--evidence", type=Path)
parser.add_argument("--stills-only", action="store_true")
args = parser.parse_args()
root = args.root.resolve()
evidence = (args.evidence or root / "evidence").resolve()
include_renders = not args.stills_only


def read(path):
    return json.loads(path.read_text())


def sha(path):
    with path.open("rb") as f:
        digest = hashlib.sha256()
        for buf in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(buf)
    return digest.hexdigest()


def rgb(path):
    return np.asarray(Image.open(path).convert("RGB"))


def diff(a, b):
    return np.abs(a.astype(np.int16) - b.astype(np.int16))


def metrics(d):
    return dict(max=int(d.max()), changedBytes=int(np.count_nonzero(d)),
                mean=round(float(d.mean()), 3))


def roi_mean(a, box):
    x0, y0, x1, y1 = box
    return np.round(a[y0:y1, x0:x1].mean(axis=(0, 1)), 2).tolist()


def sheet(path, rows, size):
    width, height = size
    label = 26
    grid = Image.new("RGB", (len(rows[0]) * width, len(rows) * (height + label)), "#171e2b")
    draw = ImageDraw.Draw(grid)
    font = ImageFont.load_default(size=16)
    for y, row in enumerate(rows):
        for x, (title, file) in enumerate(row):
            pic = Image.open(file).convert("RGB")
            pic.thumbnail(size, Image.Resampling.LANCZOS)
            top = y * (height + label)
            draw.text((x * width + 7, top + 4), title, fill="white", font=font)
            grid.paste(pic, (x * width + (width - pic.width) // 2, top + label))
    grid.save(path)


def contrast(project):
    report = read(project / "out/qc/contrast.json")
    worst = [row for s in report["scenes"] for row in s["worst"].values()]
    return dict(passed=report["pass"], frames=len(report["evidence"]["samples"]),
                coverage=dict(Counter(i["status"] for i in report["evidence"]["coverage"])),
                reportedMinima={str(t): min((r["ratio"] for r in worst if r["minimum"] == t), default=None)
                                for t in (3, 4.5)},
                failures=[r for s in report["scenes"] for r in s["failures"]])


def extract_frames(video, frames, directory, tag):
    select = "+".join(f"eq(n\\,{f})" for f in frames)
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-threads", "2", "-i", video,
                    "-vf", f"select={select}", "-vsync", "0", "-threads", "1", "-start_number", "0",
                    directory / f"{tag}-mp4-%d.png"], check=True)
    return {frame: directory / f"{tag}-mp4-{i}.png" for i, frame in enumerate(frames)}


def audio_hash(video):
    return subprocess.check_output([
        "ffmpeg", "-nostdin", "-v", "error", "-i", video, "-map", "0:a:0",
        "-c:a", "copy", "-f", "hash", "-hash", "sha256", "-"
    ], text=True).strip().split("=")[1]


index = read(evidence / "frames.json")
assert len(set(index["repeats"])) >= 2, "two independent repeat batches are required"
manifest = read(Path(__file__).resolve().parent.parent / "tests/fixtures/grading-f0/manifest.json")
results = {**index, "measurements": {}}
for tag, setup in index["cuts"].items():
    folder = evidence / tag
    media, cards, boundaries = setup["media"], setup["cards"], setup["cuts"]
    chart_frame = setup["chartFrame"]
    report = results["measurements"][tag] = {}
    previews, renders, decoded = {}, {}, {}
    for mode in ("off", "on"):
        project = root / mode
        preview_root = project if tag == "16x9" else root / f"{mode}-preview-9x16"
        suffix = "" if tag == "16x9" else ".9x16"
        if (preview_root / "out/qc/contrast.json").exists():
            assert read(preview_root / "plan/timeline.json") == read(project / f"plan/timeline{suffix}.json")
            previews[mode] = contrast(preview_root)
        if not include_renders:
            continue
        assert previews[mode]["passed"], (tag, mode, "missing or failing contrast report")
        video = project / f"out/p0-documentary{suffix}.mp4"
        qc = read(project / f"plan/review{suffix}.json")
        if qc.get("verdict") != "pass":
            sys.exit(f"QC failed for {tag} {mode}: expected PASS, got {qc.get('verdict')!r}")
        assert qc["evidence"]["timelineMatches"]
        assert qc["subject"]["sha256"] == sha(video)
        renders[mode] = dict(file=str(video.relative_to(root)), sha256=qc["subject"]["sha256"], audioPacketSha256=audio_hash(video),
                             verdict=qc["verdict"], checks=qc["checks"])
        decoded[mode] = extract_frames(video, sorted(media), folder, mode)
    if include_renders:
        assert renders["off"]["audioPacketSha256"] == renders["on"]["audioPacketSha256"], tag
    report.update(contrast=previews, qc=renders)
    chart_off = folder / f"chart-off-{chart_frame}.png"
    chart_on = folder / f"chart-on-{chart_frame}.png"
    a, b = rgb(chart_off), rgb(chart_on)
    h, w, _ = a.shape
    scale = min(w / 320, h / 180)
    offset = ((w - 320 * scale) / 2, (h - 180 * scale) / 2)
    report["chart"] = []
    for item in manifest["samples"]["chart"]["regions"]:
        box = [round(v * scale + offset[i % 2]) for i, v in enumerate(item["roi"])]
        off, on = roi_mean(a, box), roi_mean(b, box)
        assert off == item["off"] and on == item["p3SteepCpu"], (tag, item["id"], off, on)
        report["chart"].append(dict(id=item["id"], roi=box, off=off, on=on))
    samples = []
    report["media"] = {}
    for scene, frame in zip(("launch-film", "bootprint-photo"), media):
        paths = [folder / f"{mode}-{frame}.png" for mode in ("off", "on")]
        samples.append([(f"{mode.upper()} | {scene} | f{frame}", file)
                        for mode, file in zip(("off", "on"), paths)])
        a, b = map(rgb, paths)
        assert np.any(a != b), (tag, frame, "no media-grade change")
        h, w, _ = a.shape
        regions = [[round(x * w), round(y * h), round((x + .03) * w), round((y + .03) * h)]
                   for x, y in ((.44, .39), (.49, .48), (.55, .52))]
        report["media"][scene] = dict(frame=frame, rois=regions, means={})
        for mode, png in zip(("off", "on"), (a, b)):
            jpeg = rgb(folder / f"{mode}-jpeg-{frame}.jpeg")
            means = report["media"][scene]["means"][mode] = dict(
                png=[roi_mean(png, box) for box in regions],
                jpeg=[roi_mean(jpeg, box) for box in regions],
                pngToJpeg=metrics(diff(png, jpeg)))
            if include_renders:
                mp4 = rgb(decoded[mode][frame])
                means.update(mp4=[roi_mean(mp4, box) for box in regions],
                             pngToMp4=metrics(diff(png, mp4)))
    tile = (390, 220) if tag == "16x9" else (225, 400)
    sheet(folder / "per-source-color-chart.png", [
        [("OFF | F0 chart | f6", chart_off), ("ON | F0 P3 + steep LUT | f6", chart_on)], *samples], tile)
    sheet(folder / "adjacent-shots.png", [
        [(f"{mode.upper()} | f{frame}", folder / f"{mode}-{frame}.png")
         for mode in ("off", "on") for frame in pair] for pair in boundaries], tile)
    report["pixelDiff"] = {}
    rows = []
    for frame in [*media, *cards]:
        def capture(mode, layer="", repeat=""):
            return rgb(folder / f"{repeat}{mode}{layer}-{frame}.png")

        actual = diff(capture("off"), capture("on"))
        isolated = diff(capture("off", "-ui"), capture("on", "-ui"))
        if frame in media:
            assert diff(capture("off", "-ui"), capture("off")).any()
        repeats = {}
        for label in index["repeats"]:
            captures = {}
            for layer in ("", "-ui") if frame in cards else ("-ui",):
                for mode in ("off", "on"):
                    captures[f"{mode}{layer}"] = metrics(diff(capture(mode, layer), capture(mode, layer, f"{label}-")))
            repeats[label] = captures
        report["pixelDiff"][frame] = dict(composited=metrics(actual), isolatedUi=metrics(isolated), repeats=repeats)
        actual_file, ui_file = (folder / f"{t}-diff-{frame}.png" for t in ("composite", "ui"))
        for path, values in ((actual_file, actual), (ui_file, isolated)):
            Image.fromarray(np.minimum(values * 4, 255).astype(np.uint8)).save(path)
        rows.append([(f"Off | f{frame}", folder / f"off-{frame}.png"),
                     ("Composite diff x4", actual_file),
                     ("UI on matched background", folder / f"off-ui-{frame}.png"),
                     ("Isolated UI diff x4", ui_file)])
    sheet(folder / "pixel-diff.png", rows, tile)

output = evidence / ("results.json" if include_renders else "stills-results.json")
output.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
print(output)
if any(metrics["isolatedUi"]["changedBytes"] or
       (int(frame) in index["cuts"][tag]["cards"] and metrics["composited"]["changedBytes"]) or
       any(comparison["changedBytes"] for repeat in metrics["repeats"].values() for comparison in repeat.values())
       for tag, cut in results["measurements"].items() for frame, metrics in cut["pixelDiff"].items()):
    sys.exit("Non-media UI was not byte-identical in all samples; see pixel-diff sheets.")
