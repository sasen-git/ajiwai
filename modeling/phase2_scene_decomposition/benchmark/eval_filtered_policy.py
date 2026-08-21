"""Run the frozen filtered-detector + SAM + SigLIP-patch policy over the
100-image blind gold set, caching per-image patch-suppression results.

Policy (room_context_v1 candidate; verified to reproduce the 5-image spike
box counts exactly):
  union of cached gdino+owlv2 proposals
  score >= 0.20, normalized box area <= 0.18
  phrase must contain a concrete artwork term (painting / framed picture /
    framed photograph / poster / art print / picture frame) and no broad
    wall term (wall art / wall decor / wall mural / tapestry)
  greedy dedup at IoU 0.8 (score-descending)
  SAM facebook/sam-vit-base, retained boxes as prompts, union mask
  SigLIP2 NaFlex (max 256 patches): patch disabled when >=25% of its area
    overlaps the SAM mask

Outputs one JSON per image in patchmask_cache/ (resumable; delete to redo):
  grid, retained boxes, per-cell SAM area fractions, disabled patch indices.
No SigLIP forward pass is run here (embedding invariance to disabled-patch
contents was already validated in the 5-image spike).
"""
import csv, json, os, sys
import numpy as np
import torch
from PIL import Image

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
Image.MAX_IMAGE_PIXELS = None
torch.set_num_threads(16)

RET_BASE = ["painting", "framed picture", "framed photograph",
            "poster", "art print", "picture frame"]
VARIANTS = {
    # as spiked: reject-terms veto, canvas not retained, tight area cap
    "room_context_v1": {"box_area_cap": 0.18, "retain_wins": False,
                        "phrase_retain": RET_BASE, "broad_score": None},
    # bugfix: retain-term presence wins over merged reject terms; canvas retained;
    # area cap raised so genuinely large single artworks are not exempted
    "room_context_v1_1": {"box_area_cap": 0.30, "retain_wins": True,
                          "phrase_retain": RET_BASE + ["canvas"], "broad_score": None},
    # confidence-gated broad phrases: high-scoring "wall art"/"mural"/"tapestry"
    # boxes are tight object boxes, only low-scoring ones are whole-wall junk
    "room_context_v1_3": {"box_area_cap": 0.30, "retain_wins": True,
                          "phrase_retain": RET_BASE + ["canvas"],
                          "broad_score": 0.30, "broad_area_cap": 0.50},
    # CHOSEN: broad phrases admitted only when confident AND small, so whole-wall
    # boxes can never enter; concrete-phrase boxes allowed up to half the frame
    # because they are precise. Oversized broad regions are handled by exclusion,
    # not by masking (see scene_decomposition_findings.md).
    "room_context_v1_4": {"box_area_cap": 0.50, "retain_wins": True,
                          "phrase_retain": RET_BASE + ["canvas"],
                          "broad_score": 0.33, "broad_area_cap": 0.12},
}
VERSION = sys.argv[1] if len(sys.argv) > 1 else "room_context_v1"
CACHE = os.path.join(BASE, "patchmask_cache" if VERSION == "room_context_v1"
                     else f"patchmask_cache_{VERSION.split('_v')[-1]}")
os.makedirs(CACHE, exist_ok=True)

POLICY = {
    "version": VERSION,
    "detector_threshold": 0.20,
    "phrase_reject": ["wall art", "wall decor", "wall mural", "tapestry"],
    "dedup_iou": 0.8,
    "sam_model": "facebook/sam-vit-base",
    "sam_patch_overlap_threshold": 0.25,
    "siglip_model": "google/siglip2-so400m-patch16-naflex",
    "long_side": 1333,
    **VARIANTS[VERSION],
}


def keep_det(d):
    """Phrase + score + area admission test for one raw proposal."""
    ph = d["phrase"].lower()
    x0, y0, x1, y1 = d["box"]
    a = (x1 - x0) * (y1 - y0)
    has_ret = any(r in ph for r in POLICY["phrase_retain"])
    has_broad = any(r in ph for r in POLICY["phrase_reject"])
    if has_ret and (POLICY["retain_wins"] or not has_broad):
        return d["score"] >= POLICY["detector_threshold"] and a <= POLICY["box_area_cap"]
    if has_broad and POLICY.get("broad_score") is not None:
        return d["score"] >= POLICY["broad_score"] and a <= POLICY["broad_area_cap"]
    return False


def _iou(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    i = ix * iy
    aa = max(0, a[2] - a[0]) * max(0, a[3] - a[1])
    ab = max(0, b[2] - b[0]) * max(0, b[3] - b[1])
    return i / max(1e-9, aa + ab - i)


def filtered_boxes(image_id, proposals):
    cands = []
    for det in ("gdino", "owlv2"):
        for d in proposals[det].get(image_id, []):
            if not keep_det(d):
                continue
            cands.append({"box": d["box"], "score": d["score"],
                          "phrase": d["phrase"], "det": det})
    cands.sort(key=lambda d: -d["score"])
    keep = []
    for d in cands:
        if all(_iou(d["box"], k["box"]) <= POLICY["dedup_iou"] for k in keep):
            keep.append(d)
    return keep


def main():
    from transformers import SamModel, SamProcessor, AutoProcessor
    sam_proc = SamProcessor.from_pretrained(POLICY["sam_model"])
    sam = SamModel.from_pretrained(POLICY["sam_model"]).eval()
    sig_proc = AutoProcessor.from_pretrained(POLICY["siglip_model"])

    proposals = {
        "gdino": json.load(open(os.path.join(BASE, "proposals_gdino_tiny.json")))["proposals"],
        "owlv2": json.load(open(os.path.join(BASE, "proposals_owlv2_base.json")))["proposals"],
    }
    rows = list(csv.DictReader(open(os.path.join(BASE, "blind_subset.csv"))))

    for n, r in enumerate(rows):
        outp = os.path.join(CACHE, f"{int(r['idx']):03d}.json")
        if os.path.exists(outp):
            continue
        img = Image.open(r["image_path"]).convert("RGB")
        thumb = img.copy()
        thumb.thumbnail((POLICY["long_side"], POLICY["long_side"]))
        W, H = thumb.size

        enc = sig_proc(images=img, return_tensors="pt")
        gh, gw = [int(v) for v in enc["spatial_shapes"][0]]
        n_real = int(enc["pixel_attention_mask"][0].sum())

        boxes = filtered_boxes(r["image_id"], proposals)
        if boxes:
            pix_boxes = [[b["box"][0] * W, b["box"][1] * H,
                          b["box"][2] * W, b["box"][3] * H] for b in boxes]
            inputs = sam_proc(thumb, input_boxes=[pix_boxes], return_tensors="pt")
            with torch.no_grad():
                out = sam(**inputs, multimask_output=False)
            masks = sam_proc.image_processor.post_process_masks(
                out.pred_masks, inputs["original_sizes"], inputs["reshaped_input_sizes"])[0]
            union = masks[:, 0].any(dim=0).numpy().astype(np.uint8)
        else:
            union = np.zeros((H, W), np.uint8)
        sam_frac = float(union.mean())

        # per-patch SAM area fraction: BOX-filter resize = exact area average
        cell = np.asarray(Image.fromarray(union * 255).resize((gw, gh), Image.BOX),
                          dtype=np.float32) / 255.0
        disabled = np.flatnonzero(cell.reshape(-1) >= POLICY["sam_patch_overlap_threshold"])

        json.dump({
            "idx": int(r["idx"]), "image_id": r["image_id"],
            "label": r["label"], "source": r["source"],
            "grid": [gh, gw], "n_real_patches": n_real,
            "retained_boxes": boxes,
            "sam_pixel_fraction": round(sam_frac, 5),
            "cell_sam_frac": [round(float(v), 4) for v in cell.reshape(-1)],
            "disabled_patches": [int(i) for i in disabled],
            "disabled_fraction": round(len(disabled) / max(1, n_real), 5),
            "policy_version": POLICY["version"],
        }, open(outp, "w"))
        print(f"[{n+1}/{len(rows)}] idx {r['idx']}: {len(boxes)} boxes, "
              f"{len(disabled)}/{n_real} patches disabled", flush=True)
    print("done")


if __name__ == "__main__":
    main()
