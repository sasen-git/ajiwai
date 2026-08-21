"""Phase 1 error analysis — reviewable tables + contact sheets for the selected model.

Reads reports/siglip2_predictions.csv (val+test predictions of the threshold model).
Writes to error_analysis/:
  false_positives.csv / false_negatives.csv   (top-50 by confidence, with attributes)
  fp_sheet_NN.jpg / fn_sheet_NN.jpg           labeled contact sheets
  error_breakdown.json                        errors by source / room / split; auto-checks

Auto-checks per error image: resolution, extreme aspect, same-home components with >1
image (duplicate-home effects). Watermarks/text-overlays/people need eyes — the sheets
exist for that. NO relabeling here; suspected label issues go to suspected_label_issues.csv
(populated manually during review).
"""
import os, csv, json, math
from collections import Counter, defaultdict
from PIL import Image, ImageDraw, ImageFont

BASE = "/home/sasenefrem/Art_Deco/modeling/phase1_curation"
MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
OUT = os.path.join(BASE, "error_analysis")
os.makedirs(OUT, exist_ok=True)
Image.MAX_IMAGE_PIXELS = None
TOPN = 50

meta = {f"{r['source']}|{r['filename']}": r for r in csv.DictReader(open(MANIFEST))}
grp_size = Counter(r["split_group_id"] for r in meta.values())

preds = list(csv.DictReader(open(os.path.join(BASE, "reports", "siglip2_predictions.csv"))))
for p in preds:
    p["y"] = int(p["y"]); p["p"] = float([v for k, v in p.items() if k.startswith("p_")][0])

fps = sorted([p for p in preds if p["y"] == 0], key=lambda p: -p["p"])[:TOPN]   # weak predicted strong
fns = sorted([p for p in preds if p["y"] == 1], key=lambda p: p["p"])[:TOPN]    # strong predicted weak

def enrich(p):
    m = meta[p["key"]]
    w, h = int(m["width"]), int(m["height"])
    return {
        "key": p["key"], "split": p["split"], "source": p["source"], "room": p["room_group"],
        "y_true": "strong" if p["y"] else "weak", "p_strong": round(p["p"], 4),
        "width": w, "height": h,
        "low_res": min(w, h) < 640,
        "extreme_aspect": (max(w, h) / max(1, min(w, h))) > 2.2,
        "same_home_group_size": grp_size[m["split_group_id"]],
        "image_path": m["image_path"],
    }

for name, items in (("false_positives", fps), ("false_negatives", fns)):
    rows = [enrich(p) for p in items]
    with open(os.path.join(OUT, name + ".csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys())); w.writeheader()
        for r in rows: w.writerow(r)

def sheets(items, prefix, color):
    COLS, ROWS_, CW, CH, PAD = 5, 4, 320, 380, 6
    try: font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 18)
    except Exception: font = ImageFont.load_default()
    per = COLS * ROWS_
    for s in range(math.ceil(len(items) / per)):
        sheet = Image.new("RGB", (COLS * (CW + PAD) + PAD, ROWS_ * (CH + PAD) + PAD), (18, 18, 18))
        dr = ImageDraw.Draw(sheet)
        for j in range(per):
            idx = s * per + j
            if idx >= len(items): break
            e = enrich(items[idx])
            try: im = Image.open(e["image_path"]).convert("RGB")
            except Exception: continue
            im.thumbnail((CW, CH - 24))
            cx = PAD + (j % COLS) * (CW + PAD); cy = PAD + (j // COLS) * (CH + PAD)
            sheet.paste(im, (cx + (CW - im.width) // 2, cy + 24 + (CH - 24 - im.height) // 2))
            lbl = f"{e['key'].split('|')[1][:22]} p={e['p_strong']:.2f} {e['source']}/{e['split']}"
            dr.rectangle([cx, cy, cx + CW, cy + 22], fill=(0, 0, 0))
            dr.text((cx + 4, cy + 3), lbl, fill=color, font=font)
        sheet.save(os.path.join(OUT, f"{prefix}_sheet_{s:02d}.jpg"), "JPEG", quality=85)

sheets(fps, "fp", (255, 120, 120))
sheets(fns, "fn", (120, 200, 255))

def rate_table(keyf):
    t = defaultdict(lambda: [0, 0])
    for p in preds:
        wrong = (p["p"] >= 0.5) != bool(p["y"])
        t[keyf(p)][0] += wrong; t[keyf(p)][1] += 1
    return {k: {"errors": v[0], "n": v[1], "err_rate": round(v[0] / v[1], 4)}
            for k, v in sorted(t.items())}

breakdown = {
    "by_source": rate_table(lambda p: p["source"]),
    "by_room": rate_table(lambda p: p["room_group"]),
    "by_split": rate_table(lambda p: p["split"]),
    "fp_flags": {"low_res": sum(enrich(p)["low_res"] for p in fps),
                 "extreme_aspect": sum(enrich(p)["extreme_aspect"] for p in fps),
                 "in_multi_image_home_group": sum(enrich(p)["same_home_group_size"] > 1 for p in fps)},
    "fn_flags": {"low_res": sum(enrich(p)["low_res"] for p in fns),
                 "extreme_aspect": sum(enrich(p)["extreme_aspect"] for p in fns),
                 "in_multi_image_home_group": sum(enrich(p)["same_home_group_size"] > 1 for p in fns)},
}
json.dump(breakdown, open(os.path.join(OUT, "error_breakdown.json"), "w"), indent=2)
with open(os.path.join(OUT, "suspected_label_issues.csv"), "w", newline="") as f:
    csv.writer(f).writerow(["key", "current_label", "suspected_correct_label", "reviewer_note"])
print(json.dumps(breakdown, indent=2))
print(f"FP/FN tables + sheets in {OUT}")
