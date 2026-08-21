"""Feasibility spike: Grounding DINO 1.0 (tiny) wall-art detection on 8 sample rooms.

Draws detection overlays for visual inspection before any pipeline is built.
Model: IDEA-Research/grounding-dino-tiny (Apache 2.0, local weights, CPU).
"""
import csv, os, time
import torch
from PIL import Image, ImageDraw, ImageFont

MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/spike"
PROMPT = "a painting. a framed picture. wall art. a poster. a framed photograph. a canvas."
Image.MAX_IMAGE_PIXELS = None
torch.set_num_threads(8)

rows = [r for r in csv.DictReader(open(MANIFEST)) if r["eligible_curation_classifier"] == "True"]
rows.sort(key=lambda r: (r["source"], r["filename"]))
# 2 strong per source, spread out deterministically
picks = []
for src in ("ad", "scrape", "tdf", "woi"):
    s = [r for r in rows if r["source"] == src and r["label"] == "strong"]
    picks += [s[len(s) // 3], s[2 * len(s) // 3]]

from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection
mid = "IDEA-Research/grounding-dino-tiny"
proc = AutoProcessor.from_pretrained(mid)
model = AutoModelForZeroShotObjectDetection.from_pretrained(mid)
model.eval()

font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 22)
for r in picks:
    img = Image.open(r["image_path"]).convert("RGB")
    img.thumbnail((1333, 1333))
    t0 = time.time()
    inputs = proc(images=img, text=PROMPT, return_tensors="pt")
    with torch.inference_mode():
        out = model(**inputs)
    res = proc.post_process_grounded_object_detection(
        out, inputs.input_ids, threshold=0.25, text_threshold=0.2,
        target_sizes=[img.size[::-1]])[0]
    dt = time.time() - t0
    dr = ImageDraw.Draw(img)
    for score, label, box in zip(res["scores"], res["text_labels"], res["boxes"]):
        b = [round(v) for v in box.tolist()]
        dr.rectangle(b, outline=(255, 60, 60), width=4)
        dr.text((b[0] + 4, max(0, b[1] - 26)), f"{label} {score:.2f}", fill=(255, 240, 0), font=font)
    name = f"{r['source']}_{r['filename'][:40]}"
    img.save(os.path.join(OUT, f"det_{name}.jpg"), quality=88)
    print(f"{name}: {len(res['scores'])} boxes, {dt:.1f}s", flush=True)
