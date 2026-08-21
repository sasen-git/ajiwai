"""Generate numbered box overlays for gold-standard verification.

Subset: 152 of the 400 benchmark images (24 strong + 14 weak per source, seed 42,
preferring a mix of art-present y/n among weak). For each image, draws the detector's
NMS-deduplicated proposals (score >= 0.15, max 15 boxes, numbered b0..bN with scores).
A verifier then records, per image: which box numbers are NOT wall art (and what they
are), how many visible artworks have NO box, and which boxes cover multiple artworks.

Per-box scores are stored so threshold sweeps derive TP/FP at any operating point.
GOLD-STANDARD CAVEAT (disclosed in findings): gold art boxes are verified detector
proposals, so box-level recall is measured against verified-proposals + counted
misses, and IoU is only computed BETWEEN detectors, not against hand-drawn boxes.

Usage: python3 verify_overlays.py proposals_gdino_tiny.json vsheets_gdino
"""
import csv, json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
SEED = 42
Image.MAX_IMAGE_PIXELS = None


def pick_subset():
    rows = list(csv.DictReader(open(os.path.join(BASE, "audit_merged.csv"))))
    rng = np.random.RandomState(SEED)
    subset = []
    for src in ("ad", "scrape", "tdf", "woi"):
        st = [r for r in rows if r["source"] == src and r["label"] == "strong"]
        subset += [st[i] for i in sorted(rng.choice(len(st), 24, replace=False))]
        wy = [r for r in rows if r["source"] == src and r["label"] == "reject" and r["art_present"] == "y"]
        wn = [r for r in rows if r["source"] == src and r["label"] == "reject" and r["art_present"] != "y"]
        subset += [wy[i] for i in sorted(rng.choice(len(wy), min(9, len(wy)), replace=False))]
        subset += [wn[i] for i in sorted(rng.choice(len(wn), min(5, len(wn)), replace=False))]
    return subset


def nms(dets, iou_thr=0.5):
    dets = sorted(dets, key=lambda d: -d["score"])
    keep = []
    for d in dets:
        x0, y0, x1, y1 = d["box"]
        a = max(0, x1 - x0) * max(0, y1 - y0)
        ok = True
        for k in keep:
            u0, v0, u1, v1 = k["box"]
            ix = max(0, min(x1, u1) - max(x0, u0))
            iy = max(0, min(y1, v1) - max(y0, v0))
            inter = ix * iy
            ub = max(0, u1 - u0) * max(0, v1 - v0)
            if inter / max(1e-9, a + ub - inter) > iou_thr:
                ok = False
                break
        if ok:
            keep.append(d)
    return keep[:15]


def main():
    props_file, outdir = sys.argv[1], sys.argv[2]
    P = json.load(open(os.path.join(BASE, props_file)))["proposals"]
    subset = pick_subset()
    od = os.path.join(BASE, outdir)
    os.makedirs(od, exist_ok=True)
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 20)
    bigfont = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 26)
    kept_all = {}
    TW, PAD = 860, 10
    per_sheet = 2
    n_sheets = math.ceil(len(subset) / per_sheet)
    for s in range(n_sheets):
        pair = subset[s * per_sheet:(s + 1) * per_sheet]
        tiles = []
        for r in pair:
            img = Image.open(r["image_path"]).convert("RGB")
            img.thumbnail((TW, TW))
            dr = ImageDraw.Draw(img)
            W, H = img.size
            kept = nms(P.get(r["image_id"], []))
            kept_all[r["image_id"]] = kept
            for bi, d in enumerate(kept):
                x0, y0, x1, y1 = d["box"]
                bx = [x0 * W, y0 * H, x1 * W, y1 * H]
                col = (255, 60, 60) if d["score"] >= 0.30 else (255, 170, 40)
                dr.rectangle(bx, outline=col, width=3)
                lab = f"b{bi} {d['score']:.2f}"
                ty = max(0, bx[1] - 22)
                dr.rectangle([bx[0], ty, bx[0] + 9 * len(lab) + 8, ty + 22], fill=(0, 0, 0))
                dr.text((bx[0] + 4, ty + 1), lab, fill=(255, 240, 0), font=font)
            tiles.append((r, img))
        hh = max(t[1].height for t in tiles) + 36
        sheet = Image.new("RGB", (per_sheet * (TW + PAD) + PAD, hh + PAD * 2), (12, 12, 12))
        dr = ImageDraw.Draw(sheet)
        for j, (r, img) in enumerate(tiles):
            cx = PAD + j * (TW + PAD)
            dr.text((cx + 4, PAD), f"[{r['idx']}] {r['source']}/{r['label'][:1]} art={r['art_present']} n={r['n_art']}",
                    fill=(255, 220, 0), font=bigfont)
            sheet.paste(img, (cx + (TW - img.width) // 2, PAD + 36))
        sheet.save(os.path.join(od, f"v_{s:02d}.jpg"), "JPEG", quality=87)
    json.dump(kept_all, open(os.path.join(BASE, f"kept_{outdir}.json"), "w"))
    print(f"{n_sheets} verification sheets in {od}; kept boxes saved")


if __name__ == "__main__":
    main()
