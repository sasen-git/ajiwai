"""Reproducible art-masking pipeline (Phase 2 scene decomposition).

Policy (set by benchmark; see reports/detection_benchmark.json):
  boxes = NMS(union of detector proposals at per-detector thresholds)
  drop boxes with normalized area > AREA_CAP (whole-wall/room false groups)
  dilate each box by DILATE (fraction of image dimension per side)
  mask = union of dilated boxes

Fill strategies (compared in the strategy study):
  neutral   fill with per-image median border color (flat, obviously synthetic)
  blur      strong Gaussian blur of the region (keeps palette, kills content)
  inpaint   OpenCV Telea inpainting (cheap contextual fill)

Never overwrites originals. Outputs:
  images/art_masked/{strategy}/<source>__<filename>   masked image
  images/masks/<source>__<filename>.png               binary mask (white = masked)
  masking_manifest.csv                                one row per processed image
"""
import csv, json, os
import numpy as np
from PIL import Image, ImageFilter

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition"
BENCH = os.path.join(BASE, "benchmark")
Image.MAX_IMAGE_PIXELS = None

POLICY = {  # provisional; frozen after benchmark review
    "detectors": {"gdino": 0.25, "owlv2": 0.25},
    "area_cap": 0.45,
    "dilate": 0.02,
    "nms_iou": 0.9,   # only collapse near-identical boxes; overlaps merge via union anyway
    "detector_versions": {
        "gdino": "IDEA-Research/grounding-dino-tiny @ transformers 5.15.0, 2-prompt ensemble",
        "owlv2": "google/owlv2-base-patch16-ensemble @ transformers 5.15.0, 9 queries",
    },
    "version": "artmask_v0.2",
}


def boxes_for(image_id, proposals):
    out = []
    for det, thr in POLICY["detectors"].items():
        for d in proposals[det].get(image_id, []):
            if d["score"] < thr:
                continue
            x0, y0, x1, y1 = d["box"]
            if (x1 - x0) * (y1 - y0) > POLICY["area_cap"]:
                continue
            out.append({"box": d["box"], "score": d["score"], "det": det})
    return out


def build_mask(size, boxes):
    W, H = size
    m = np.zeros((H, W), np.uint8)
    dl = POLICY["dilate"]
    for b in boxes:
        x0, y0, x1, y1 = b["box"]
        x0, y0 = max(0, x0 - dl), max(0, y0 - dl)
        x1, y1 = min(1, x1 + dl), min(1, y1 + dl)
        m[int(y0 * H):int(np.ceil(y1 * H)), int(x0 * W):int(np.ceil(x1 * W))] = 255
    return m


def apply_fill(img, mask, strategy):
    arr = np.asarray(img).copy()
    mm = mask > 0
    if not mm.any():
        return img
    if strategy == "neutral":
        border = np.concatenate([arr[0], arr[-1], arr[:, 0], arr[:, -1]])
        fill = np.median(border, axis=0).astype(np.uint8)
        arr[mm] = fill
        return Image.fromarray(arr)
    if strategy == "blur":
        r = max(20, int(0.03 * max(img.size)))
        blurred = np.asarray(img.filter(ImageFilter.GaussianBlur(r)))
        arr[mm] = blurred[mm]
        return Image.fromarray(arr)
    if strategy == "inpaint":
        import cv2
        bgr = arr[:, :, ::-1].copy()
        out = cv2.inpaint(bgr, (mask > 0).astype(np.uint8), 5, cv2.INPAINT_TELEA)
        return Image.fromarray(out[:, :, ::-1])
    raise ValueError(strategy)


def process(rows, proposals, strategies=("neutral", "blur", "inpaint"), long_side=1333,
            outdir=None, manifest_path=None):
    outdir = outdir or os.path.join(BASE, "images")
    man = []
    for r in rows:
        img = Image.open(r["image_path"]).convert("RGB")
        img.thumbnail((long_side, long_side))
        boxes = boxes_for(r["image_id"], proposals)
        mask = build_mask(img.size, boxes)
        stem = r["image_id"].replace("|", "__")
        mp = os.path.join(outdir, "masks", stem + ".png")
        os.makedirs(os.path.dirname(mp), exist_ok=True)
        Image.fromarray(mask).save(mp)
        paths = {}
        for s in strategies:
            op = os.path.join(outdir, "art_masked", s, stem)
            os.makedirs(os.path.dirname(op), exist_ok=True)
            apply_fill(img, mask, s).save(op, quality=90)
            paths[s] = op
        man.append({
            "image_id": r["image_id"], "original_path": r["image_path"],
            "mask_path": mp, **{f"masked_path_{s}": paths[s] for s in strategies},
            "art_present": r.get("art_present", ""),
            "detector_confidence": round(max((b["score"] for b in boxes), default=0.0), 4),
            "num_art_regions": len(boxes),
            "mask_fraction": round(float((mask > 0).mean()), 4),
            "detector_version": POLICY["version"],
        })
    if manifest_path:
        with open(manifest_path, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(man[0].keys()))
            w.writeheader()
            for m in man:
                w.writerow(m)
    return man


if __name__ == "__main__":
    proposals = {"gdino": json.load(open(os.path.join(BENCH, "proposals_gdino_tiny.json")))["proposals"],
                 "owlv2": json.load(open(os.path.join(BENCH, "proposals_owlv2_base.json")))["proposals"]}
    rows = list(csv.DictReader(open(os.path.join(BENCH, "audit_merged.csv"))))
    process(rows, proposals, manifest_path=os.path.join(BASE, "masking_manifest_benchmark.csv"))
    print("masked benchmark set written")
