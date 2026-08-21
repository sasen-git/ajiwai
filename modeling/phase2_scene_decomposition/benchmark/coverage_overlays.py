"""Coverage overlays for the 100-image blind-gold recall measurement.

For each blind-subset image, draws ALL NMS-deduplicated detector proposals
(score >= 0.15, max 15) with score labels. A judge then records, for every
blind-enumerated instance, the score of the highest-scoring box that covers it
(instance mostly inside the box), or "none". One pass therefore yields
instance-level recall at EVERY candidate threshold:
  recall(t) = fraction of instances whose best covering box has score >= t.

Usage: python3 coverage_overlays.py proposals_gdino_tiny.json csheets_gdino
"""
import csv, json, os, sys
from PIL import Image, ImageDraw, ImageFont

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
Image.MAX_IMAGE_PIXELS = None
sys.path.insert(0, BASE)
from verify_overlays import nms


def main():
    props_file, outdir = sys.argv[1], sys.argv[2]
    P = json.load(open(os.path.join(BASE, props_file)))["proposals"]
    blind = list(csv.DictReader(open(os.path.join(BASE, "blind_subset.csv"))))
    od = os.path.join(BASE, outdir)
    os.makedirs(od, exist_ok=True)
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 20)
    kept_all = {}
    for r in blind:
        img = Image.open(r["image_path"]).convert("RGB")
        img.thumbnail((1100, 1100))
        dr = ImageDraw.Draw(img)
        W, H = img.size
        kept = nms(P.get(r["image_id"], []))
        kept_all[r["image_id"]] = kept
        for bi, d in enumerate(kept):
            x0, y0, x1, y1 = d["box"]
            bx = [x0 * W, y0 * H, x1 * W, y1 * H]
            col = (255, 60, 60) if d["score"] >= 0.30 else (255, 170, 40)
            dr.rectangle(bx, outline=col, width=3)
            lab = f"b{bi}:{d['score']:.2f}"
            ty = max(0, bx[1] - 22)
            dr.rectangle([bx[0], ty, bx[0] + 10 * len(lab) + 8, ty + 22], fill=(0, 0, 0))
            dr.text((bx[0] + 4, ty + 1), lab, fill=(255, 240, 0), font=font)
        img.save(os.path.join(od, f"c_{int(r['idx']):03d}.jpg"), "JPEG", quality=86)
    json.dump(kept_all, open(os.path.join(BASE, f"kept_{outdir}.json"), "w"))
    print(f"{len(blind)} coverage overlays in {od}")


if __name__ == "__main__":
    main()
