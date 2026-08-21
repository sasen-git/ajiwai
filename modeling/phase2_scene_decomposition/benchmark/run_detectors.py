"""Run candidate detectors over the 400-image benchmark sample at LOW threshold.

Saves raw proposals (normalized xyxy boxes, scores, matched phrase) per detector to
proposals_{tag}.json for later verification and threshold sweeps. Nothing is decided
here; thresholds are chosen after gold-standard verification.

Detectors:
  gdino_tiny  IDEA-Research/grounding-dino-tiny (Apache 2.0), 2-prompt ensemble
  owlv2_base  google/owlv2-base-patch16-ensemble (Apache 2.0), phrase queries

Usage: python3 run_detectors.py gdino_tiny|owlv2_base
"""
import csv, json, os, sys, time
import torch
from PIL import Image

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
Image.MAX_IMAGE_PIXELS = None
torch.set_num_threads(8)
LONG = 1333
GDINO_PROMPTS = [
    "a painting. a framed picture. wall art. a poster. a framed photograph. a canvas.",
    "artwork hanging on a wall. a picture frame. framed wall decor. an art print. a wall mural. a tapestry.",
]
OWL_QUERIES = ["a painting", "a framed picture", "wall art", "a poster", "a framed photograph",
               "a canvas print", "an art print", "a wall mural", "a tapestry"]

def load_sample():
    return list(csv.DictReader(open(os.path.join(BASE, "sample_manifest.csv"))))

def prep(path):
    img = Image.open(path).convert("RGB")
    img.thumbnail((LONG, LONG))
    return img

def run_gdino(rows):
    from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection
    mid = "IDEA-Research/grounding-dino-tiny"
    proc = AutoProcessor.from_pretrained(mid)
    model = AutoModelForZeroShotObjectDetection.from_pretrained(mid).eval()
    out = {}
    t0 = time.time()
    for i, r in enumerate(rows):
        img = prep(r["image_path"])
        W, H = img.size
        dets = []
        with torch.inference_mode():
            for pi, prompt in enumerate(GDINO_PROMPTS):
                inputs = proc(images=img, text=prompt, return_tensors="pt")
                res = proc.post_process_grounded_object_detection(
                    model(**inputs), inputs.input_ids, threshold=0.15, text_threshold=0.15,
                    target_sizes=[(H, W)])[0]
                for s, l, b in zip(res["scores"], res["text_labels"], res["boxes"]):
                    x0, y0, x1, y1 = [float(v) for v in b.tolist()]
                    dets.append({"box": [round(x0 / W, 4), round(y0 / H, 4),
                                         round(x1 / W, 4), round(y1 / H, 4)],
                                 "score": round(float(s), 4), "phrase": l, "prompt_set": pi})
        out[r["image_id"]] = dets
        if (i + 1) % 25 == 0:
            el = time.time() - t0
            print(f"gdino {i+1}/{len(rows)} {el/(i+1):.1f}s/img eta {(len(rows)-i-1)*el/(i+1)/60:.0f}m", flush=True)
    return out, {"model": mid, "prompts": GDINO_PROMPTS, "threshold_raw": 0.15, "long_side": LONG}

def run_owlv2(rows):
    from transformers import Owlv2Processor, Owlv2ForObjectDetection
    mid = "google/owlv2-base-patch16-ensemble"
    proc = Owlv2Processor.from_pretrained(mid)
    model = Owlv2ForObjectDetection.from_pretrained(mid).eval()
    out = {}
    t0 = time.time()
    for i, r in enumerate(rows):
        img = prep(r["image_path"])
        W, H = img.size
        dets = []
        with torch.inference_mode():
            inputs = proc(text=[OWL_QUERIES], images=img, return_tensors="pt")
            res = proc.post_process_grounded_object_detection(
                outputs=model(**inputs), threshold=0.10, target_sizes=[(H, W)])[0]
        for s, l, b in zip(res["scores"], res["labels"], res["boxes"]):
            x0, y0, x1, y1 = [float(v) for v in b.tolist()]
            dets.append({"box": [round(max(0, x0) / W, 4), round(max(0, y0) / H, 4),
                                 round(min(W, x1) / W, 4), round(min(H, y1) / H, 4)],
                         "score": round(float(s), 4), "phrase": OWL_QUERIES[int(l)], "prompt_set": 0})
        out[r["image_id"]] = dets
        if (i + 1) % 25 == 0:
            el = time.time() - t0
            print(f"owlv2 {i+1}/{len(rows)} {el/(i+1):.1f}s/img eta {(len(rows)-i-1)*el/(i+1)/60:.0f}m", flush=True)
    return out, {"model": mid, "queries": OWL_QUERIES, "threshold_raw": 0.10, "long_side": LONG}

if __name__ == "__main__":
    tag = sys.argv[1]
    rows = load_sample()
    fn = {"gdino_tiny": run_gdino, "owlv2_base": run_owlv2}[tag]
    out, meta = fn(rows)
    json.dump({"meta": meta, "proposals": out},
              open(os.path.join(BASE, f"proposals_{tag}.json"), "w"))
    n = sum(len(v) for v in out.values())
    print(f"{tag}: {n} raw proposals over {len(out)} images")
