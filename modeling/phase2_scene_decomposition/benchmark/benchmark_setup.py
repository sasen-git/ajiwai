"""Build the artwork-detection benchmark sample + audit montages.

Sample: 400 images from the Phase 1 cohort (eligible_curation_classifier == True),
stratified 60 strong + 40 weak per source (ad/scrape/tdf/woi), seed 42, deterministic.
Outputs:
  sample_manifest.csv      image_id, source, label, split, w, h, image_path, sheet, tile
  audit_sheets/audit_XX.jpg   20-up montages (5x4), tile index printed on each tile
"""
import csv, os, math
import numpy as np
from PIL import Image, ImageDraw, ImageFont

MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
SEED = 42
PER = {"strong": 60, "reject": 40}   # label column uses strong|reject
Image.MAX_IMAGE_PIXELS = None

rows = [r for r in csv.DictReader(open(MANIFEST)) if r["eligible_curation_classifier"] == "True"]
rows.sort(key=lambda r: (r["source"], r["filename"]))
rng = np.random.RandomState(SEED)
sample = []
for src in ("ad", "scrape", "tdf", "woi"):
    for lab, n in PER.items():
        pool = [r for r in rows if r["source"] == src and r["label"] == lab]
        idx = rng.choice(len(pool), size=min(n, len(pool)), replace=False)
        sample += [pool[i] for i in sorted(idx)]
print(f"sample: {len(sample)}")

os.makedirs(os.path.join(BASE, "audit_sheets"), exist_ok=True)
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 26)
COLS, ROWS_, CW, CH, PAD = 5, 4, 330, 330, 6
per_sheet = COLS * ROWS_
out_rows = []
for s in range(math.ceil(len(sample) / per_sheet)):
    sheet = Image.new("RGB", (COLS * (CW + PAD) + PAD, ROWS_ * (CH + PAD) + PAD), (15, 15, 15))
    dr = ImageDraw.Draw(sheet)
    for j in range(per_sheet):
        gi = s * per_sheet + j
        if gi >= len(sample):
            break
        r = sample[gi]
        im = Image.open(r["image_path"]).convert("RGB")
        im.thumbnail((CW, CH - 30))
        cx = PAD + (j % COLS) * (CW + PAD)
        cy = PAD + (j // COLS) * (CH + PAD)
        sheet.paste(im, (cx + (CW - im.width) // 2, cy + 30 + (CH - 30 - im.height) // 2))
        dr.rectangle([cx, cy, cx + CW, cy + 28], fill=(0, 0, 0))
        dr.text((cx + 6, cy + 1), f"#{gi:03d} {r['source']}/{r['label'][:1]}", fill=(255, 220, 0), font=font)
        out_rows.append({"idx": gi, "image_id": f"{r['source']}|{r['filename']}",
                         "source": r["source"], "label": r["label"], "split": r["split"],
                         "width": r["width"], "height": r["height"],
                         "image_path": r["image_path"], "sheet": f"audit_{s:02d}.jpg", "tile": j})
    sheet.save(os.path.join(BASE, "audit_sheets", f"audit_{s:02d}.jpg"), "JPEG", quality=86)
with open(os.path.join(BASE, "sample_manifest.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(out_rows[0].keys()))
    w.writeheader()
    for r in out_rows:
        w.writerow(r)
print(f"sheets: {math.ceil(len(sample)/per_sheet)}, manifest rows: {len(out_rows)}")
