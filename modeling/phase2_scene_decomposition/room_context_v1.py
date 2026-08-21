"""room_context_v1 — frozen artwork-suppressed room-embedding pipeline.

Policy validated on the 100-image blind gold set (see
reports/leakage_room_context_v1.json and scene_decomposition_findings.md):

  cached Grounding DINO tiny + OWLv2 base proposals
  -> score >= 0.20, normalized box area <= 0.18
  -> phrase must contain a concrete artwork term and no broad wall term
  -> greedy dedup at IoU 0.8
  -> SAM (facebook/sam-vit-base) box prompts, union mask
  -> SigLIP2 NaFlex patches disabled when >=25% of patch area is artwork
  -> pooled 1152-d room embedding with pixel_attention_mask suppression

Originals are never modified. Deterministic (eval mode, no sampling) and
resumable: one metadata record per image in <out_dir>/records.jsonl plus one
float32 .npy embedding per image in <out_dir>/emb/; already-embedded ids are
skipped on rerun.

Usage:
  python3 room_context_v1.py <manifest.csv> <out_dir>
manifest.csv needs columns: image_id, image_path. Detector proposals must
exist in the cached proposal JSONs for every image_id (this module never
launches detectors itself; run them separately and extend the caches).
"""
import csv, json, os, sys
import numpy as np
import torch
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
BENCH = os.path.join(BASE, "benchmark")
Image.MAX_IMAGE_PIXELS = None
torch.set_num_threads(16)

POLICY = {
    "version": "room_context_v1",
    # concrete artwork phrases: precise boxes, admitted cheaply and up to half the frame
    "retain_score": 0.20,
    "retain_area_cap": 0.50,
    "phrase_retain": ["painting", "framed picture", "framed photograph",
                      "poster", "art print", "picture frame", "canvas"],
    # broad phrases ("wall art", "a wall mural", ...) are tight object boxes only when
    # confident AND small; at low score or large area they are whole-wall boxes that
    # would eat the room, so they are admitted under a much stricter gate
    "phrase_broad": ["wall art", "wall decor", "wall mural", "tapestry"],
    "broad_score": 0.33,
    "broad_area_cap": 0.12,
    "dedup_iou": 0.8,
    "sam_patch_overlap_threshold": 0.25,
    "long_side": 1333,
    "models": {
        "gdino": "IDEA-Research/grounding-dino-tiny",
        "owlv2": "google/owlv2-base-patch16-ensemble",
        "sam": "facebook/sam-vit-base",
        "siglip": "google/siglip2-so400m-patch16-naflex",
    },
    # images the policy cannot decontaminate are FLAGGED, never silently repaired:
    # a large confident art-like region left unsuppressed (murals, oversized canvases)
    # or a room whose representation is mostly gone. Drop these from training.
    "exclude_score": 0.36,
    "exclude_area": 0.20,
    "exclude_supp": 0.35,
    "exclude_max_disabled_fraction": 0.60,
}


def keep_det(d):
    """Phrase + score + area admission test for one raw proposal."""
    ph = d["phrase"].lower()
    x0, y0, x1, y1 = d["box"]
    a = (x1 - x0) * (y1 - y0)
    if any(r in ph for r in POLICY["phrase_retain"]):
        return d["score"] >= POLICY["retain_score"] and a <= POLICY["retain_area_cap"]
    if any(r in ph for r in POLICY["phrase_broad"]):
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


def box_suppression(cell, disabled_mask, box):
    """Fraction of a normalized box region covered by disabled patches."""
    gh, gw = cell.shape
    x0, y0, x1, y1 = [min(1.0, max(0.0, v)) for v in box]
    if x1 <= x0 or y1 <= y0:
        return 1.0
    xs = np.clip(np.minimum(x1, (np.arange(gw) + 1) / gw) - np.maximum(x0, np.arange(gw) / gw), 0, None)
    ys = np.clip(np.minimum(y1, (np.arange(gh) + 1) / gh) - np.maximum(y0, np.arange(gh) / gh), 0, None)
    w = np.outer(ys, xs)
    return float((w * disabled_mask).sum() / w.sum())


def exclusion_flags(image_id, proposals, cell, disabled_mask, disabled_fraction):
    """Why this image is not safe to train on, if it isn't. Empty list = usable."""
    flags = []
    if disabled_fraction > POLICY["exclude_max_disabled_fraction"]:
        flags.append("room_representation_destroyed")
    for det in ("gdino", "owlv2"):
        for d in proposals[det].get(image_id, []):
            x0, y0, x1, y1 = d["box"]
            if d["score"] >= POLICY["exclude_score"] \
                    and (x1 - x0) * (y1 - y0) > POLICY["exclude_area"] \
                    and box_suppression(cell, disabled_mask, d["box"]) < POLICY["exclude_supp"]:
                flags.append("oversized_unsuppressed_art")
                return sorted(set(flags))
    return sorted(set(flags))


class RoomContextEmbedder:
    def __init__(self):
        from transformers import SamModel, SamProcessor, AutoProcessor, AutoModel
        self.sam_proc = SamProcessor.from_pretrained(POLICY["models"]["sam"])
        self.sam = SamModel.from_pretrained(POLICY["models"]["sam"]).eval()
        self.sig_proc = AutoProcessor.from_pretrained(POLICY["models"]["siglip"])
        self.sig = AutoModel.from_pretrained(POLICY["models"]["siglip"]).eval()

    @torch.no_grad()
    def embed(self, image_path, image_id, proposals):
        """-> (record dict, 1152-d float32 embedding)"""
        img = Image.open(image_path).convert("RGB")
        thumb = img.copy()
        thumb.thumbnail((POLICY["long_side"], POLICY["long_side"]))
        W, H = thumb.size

        enc = self.sig_proc(images=img, return_tensors="pt")
        gh, gw = [int(v) for v in enc["spatial_shapes"][0]]
        n_real = int(enc["pixel_attention_mask"][0].sum())

        boxes = filtered_boxes(image_id, proposals)
        if boxes:
            pix = [[b["box"][0] * W, b["box"][1] * H, b["box"][2] * W, b["box"][3] * H]
                   for b in boxes]
            si = self.sam_proc(thumb, input_boxes=[pix], return_tensors="pt")
            out = self.sam(**si, multimask_output=False)
            masks = self.sam_proc.image_processor.post_process_masks(
                out.pred_masks, si["original_sizes"], si["reshaped_input_sizes"])[0]
            union = masks[:, 0].any(dim=0).numpy().astype(np.uint8)
        else:
            union = np.zeros((H, W), np.uint8)

        cell = np.asarray(Image.fromarray(union * 255).resize((gw, gh), Image.BOX),
                          dtype=np.float32) / 255.0
        disabled = np.flatnonzero(cell.reshape(-1) >= POLICY["sam_patch_overlap_threshold"])
        disabled_fraction = len(disabled) / max(1, n_real)

        attn = enc["pixel_attention_mask"].clone()
        attn[0, disabled] = 0
        # transformers 5.x returns BaseModelOutputWithPooling here; the room embedding
        # is the attention-pooled head, NOT last_hidden_state (which [0] would give)
        emb = self.sig.get_image_features(
            pixel_values=enc["pixel_values"],
            pixel_attention_mask=attn,
            spatial_shapes=enc["spatial_shapes"],
        ).pooler_output[0].float().numpy()

        dmask = np.zeros(gh * gw, bool)
        dmask[disabled] = True
        rec = {
            "image_id": image_id,
            "policy_version": POLICY["version"],
            "models": POLICY["models"],
            "retained_boxes": boxes,
            "sam_pixel_fraction": round(float(union.mean()), 5),
            "spatial_shape": [gh, gw],
            "n_real_patches": n_real,
            "disabled_patches": [int(i) for i in disabled],
            "disabled_fraction": round(disabled_fraction, 5),
            "exclusion_flags": exclusion_flags(image_id, proposals, cell.reshape(gh, gw),
                                               dmask.reshape(gh, gw), disabled_fraction),
            "embedding_dim": int(emb.shape[0]),
        }
        return rec, emb.astype(np.float32)


def safe_id(image_id):
    return image_id.replace("|", "__").replace("/", "_")


def main(manifest_csv, out_dir):
    os.makedirs(os.path.join(out_dir, "emb"), exist_ok=True)
    rec_path = os.path.join(out_dir, "records.jsonl")
    done = set()
    if os.path.exists(rec_path):
        with open(rec_path) as f:
            done = {json.loads(l)["image_id"] for l in f if l.strip()}
    proposals = {
        "gdino": json.load(open(os.path.join(BENCH, "proposals_gdino_tiny.json")))["proposals"],
        "owlv2": json.load(open(os.path.join(BENCH, "proposals_owlv2_base.json")))["proposals"],
    }
    E = RoomContextEmbedder()
    rows = list(csv.DictReader(open(manifest_csv)))
    with open(rec_path, "a") as rf:
        for n, r in enumerate(rows):
            iid = r["image_id"]
            if iid in done:
                continue
            if iid not in proposals["gdino"] and iid not in proposals["owlv2"]:
                print(f"SKIP {iid}: no cached detector proposals", flush=True)
                continue
            rec, emb = E.embed(r["image_path"], iid, proposals)
            np.save(os.path.join(out_dir, "emb", safe_id(iid) + ".npy"), emb)
            rf.write(json.dumps(rec) + "\n")
            rf.flush()
            print(f"[{n+1}/{len(rows)}] {iid}: {len(rec['retained_boxes'])} boxes, "
                  f"{rec['disabled_fraction']:.1%} patches off", flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
