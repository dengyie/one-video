import json, math, os, numpy as np
from PIL import Image
F = os.path.expanduser("~/work/c2/frames"); B = os.path.expanduser("~/work/p0/out/baseline")
names = ["01-launch.png","02-bootprint.png","03-chapter-title.png","04-chart.png","05-closing.png"]
img = lambda p: np.asarray(Image.open(p).convert("RGB")).astype(np.float64)
def psnr(a, b):
    m = ((a-b)**2).mean(); return math.inf if m == 0 else 10*math.log10(255**2/m)
out = {"baselinePsnr": {}, "isolation": {}, "contrast": {}, "theme": {}}
for v in ["paper-absent","paper-false","paper-none"]:
    out["baselinePsnr"][v] = {n: (lambda p: "identical" if p==math.inf else round(p,2))(psnr(img(f"{F}/{v}/{n}"), img(f"{B}/{n}"))) for n in names}
def glyphs(v, n, frame):
    """Pixels the text layer itself paints: full frame minus the text-free background render differ by > 60."""
    full = img(f"{F}/{v}/probe/{n}"); bg = f"{F}/{v}/probe/contrast-{frame}.png"
    if not os.path.exists(bg): return None
    return np.abs(full - img(bg)).max(axis=2) > 60
regions = {v: {p["frame"]: p for p in json.load(open(f"{F}/{v}/probe/regions.json"))} for v in os.listdir(F)}
frames = [p["frame"] for p in json.load(open(f"{F}/paper-on/probe/regions.json"))]
def compare(off, on):
    res = {}
    for n, fr in zip(names, frames):
        a, b = img(f"{F}/{off}/{n}"), img(f"{F}/{on}/{n}")
        d = np.abs(a-b).max(axis=2); H, W = d.shape
        mask = glyphs(off, n, fr); mask2 = glyphs(on, n, fr)
        row = {"psnr": "identical" if psnr(a,b)==math.inf else round(psnr(a,b),2), "changedPx": round(float((d>2).mean()),4)}
        if mask is not None and mask2 is not None:
            core = mask & mask2
            row["textGlyphPx"] = int(core.sum()); row["textGlyphMaxDelta"] = int(d[core].max()) if core.any() else 0
            row["textGlyphMeanDelta"] = round(float(d[core].mean()),3) if core.any() else 0
        # bottom strip (captions) and credit corners
        boxes = {}
        for r in regions[on][fr]["regions"] or []:
            x0,y0,x1,y1 = r["box"]; k = r["kind"]
            sub = d[int(y0*H):int(y1*H), int(x0*W):int(x1*W)]
            boxes.setdefault(k, []).append(round(float((sub>2).mean()),3))
        row["boxChangedFraction"] = boxes
        res[n] = row
    return res
out["isolation"]["paper: absent→on (media grade)"] = compare("paper-absent","paper-on")
out["isolation"]["paper: none(asset grade present)→absent"] = compare("paper-absent","paper-none")
out["isolation"]["print: absent→on"] = compare("print-absent","print-on")
out["isolation"]["paper+FilmLook: grade off→on"] = compare("paper-look-off","paper-look-on")
out["isolation"]["FilmLook only: paper-absent→look"] = compare("paper-absent","paper-look-off")
out["theme"]["paper-absent→print-absent"] = compare("paper-absent","print-absent")
for v in sorted(os.listdir(F)):
    c = json.load(open(f"{F}/{v}/contrast.json"))
    worst = min(((w["ratio"], s["scene"], w["kind"]) for s in c["scenes"] for w in s["worst"].values()), default=None)
    out["contrast"][v] = {"pass": c["pass"], "worstRatio": round(worst[0],2), "worstAt": f"{worst[1]}/{worst[2]}", "failures": sum(len(s["failures"]) for s in c["scenes"])}
json.dump(out, open(os.path.expanduser("~/work/c2/c2-results.json"),"w"), ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False)[:6000])
wm = {}
for n in names:
    a, off, on = img(f"{F}/paper-absent/{n}"), img(f"{F}/paper-wm-off/{n}"), img(f"{F}/paper-wm-on/{n}")
    mask = np.abs(off - a).max(axis=2) > 30
    d = np.abs(on - off).max(axis=2)
    ys, xs = np.nonzero(mask)
    wm[n] = {"watermarkPx": int(mask.sum()), "bbox": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())] if mask.any() else None,
             "maxDeltaOnWatermark": int(d[mask].max()) if mask.any() else None, "meanDeltaOnWatermark": round(float(d[mask].mean()),3) if mask.any() else None,
             "frameChangedPx": round(float((d>2).mean()),4)}
out["watermark: grade off→on"] = wm
c = json.load(open(f"{F}/paper-wm-on/contrast.json")); out["contrast"]["paper-wm-on"] = {"pass": c["pass"], "failures": sum(len(s["failures"]) for s in c["scenes"])}
json.dump(out, open(os.path.expanduser("~/work/c2/c2-results.json"),"w"), ensure_ascii=False, indent=1)
print(json.dumps(wm)); print(json.dumps({k: {n: (r["psnr"], r["changedPx"], r.get("textGlyphMaxDelta")) for n, r in v.items()} for k, v in out["isolation"].items()}, ensure_ascii=False))
