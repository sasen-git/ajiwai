"""Phase 1 — frozen SigLIP 2 image-embedding extraction for the curation cohort.

Reads dataset/v2/manifest.csv (frozen, read-only), embeds every eligible image with the
verified checkpoint, and writes:
  modeling/phase1_curation/embeddings/<tag>.npz          (filename+source keys, float32 X)
  modeling/phase1_curation/embeddings/<tag>.provenance.json

Usage:
  python3 extract_embeddings.py                # SigLIP 2 So400m NaFlex (primary)
  python3 extract_embeddings.py --start 0 --limit 8   # smoke test

No labels, sources, or metadata enter the model — images only.
CPU inference in bfloat16 (no GPU on this machine); embeddings cast to float32 on save.
"""
import os, csv, json, time, argparse, platform
import importlib.metadata as md
import numpy as np
import torch
from PIL import Image

MODEL_ID = "google/siglip2-so400m-patch16-naflex"
ADECO = "/home/sasenefrem/Art_Deco"
MANIFEST = os.path.join(ADECO, "dataset/v2/manifest.csv")
OUTDIR = os.path.join(ADECO, "modeling/phase1_curation/embeddings")
TAG = "siglip2_so400m_naflex"
Image.MAX_IMAGE_PIXELS = None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--batch", type=int, default=8)
    args = ap.parse_args()

    rows = [r for r in csv.DictReader(open(MANIFEST))
            if r["eligible_curation_classifier"] == "True"]
    rows.sort(key=lambda r: (r["source"], r["filename"]))   # deterministic order
    sel = rows[args.start: args.start + args.limit if args.limit else None]
    print(f"cohort={len(rows)} embedding={len(sel)} (start={args.start})")

    from transformers import AutoModel, AutoProcessor
    t0 = time.time()
    processor = AutoProcessor.from_pretrained(MODEL_ID)
    model = AutoModel.from_pretrained(MODEL_ID, torch_dtype=torch.bfloat16)
    model.eval()
    try:
        from huggingface_hub import model_info
        revision = model_info(MODEL_ID).sha
    except Exception:
        revision = "unknown(offline)"
    print(f"model loaded in {time.time()-t0:.1f}s, revision={revision}")

    torch.set_num_threads(max(1, os.cpu_count() - 2))
    feats, keys, failures = [], [], []
    t0 = time.time()
    with torch.inference_mode():
        for bstart in range(0, len(sel), args.batch):
            batch = sel[bstart: bstart + args.batch]
            imgs, brows = [], []
            for r in batch:
                try:
                    im = Image.open(r["image_path"]).convert("RGB")
                    imgs.append(im); brows.append(r)
                except Exception as e:
                    failures.append({"filename": r["filename"], "source": r["source"],
                                     "error": str(e)[:200]})
            if not imgs:
                continue
            inputs = processor(images=imgs, return_tensors="pt")
            inputs = {k: (v.to(torch.bfloat16) if v.dtype == torch.float32 else v)
                      for k, v in inputs.items()}
            emb = model.get_image_features(**inputs)          # pooled, contrastive-aligned
            feats.append(emb.float().numpy())
            keys += [f"{r['source']}|{r['filename']}" for r in brows]
            done = bstart + len(batch)
            if done % 80 < args.batch or done == len(sel):
                rate = done / (time.time() - t0)
                print(f"  {done}/{len(sel)}  {rate:.2f} img/s  eta {((len(sel)-done)/rate)/60:.0f} min", flush=True)

    X = np.concatenate(feats, axis=0) if feats else np.zeros((0, 0), np.float32)
    os.makedirs(OUTDIR, exist_ok=True)
    suffix = "" if args.limit is None and args.start == 0 else f"_part{args.start}"
    np.savez_compressed(os.path.join(OUTDIR, TAG + suffix + ".npz"),
                        X=X, keys=np.array(keys))
    prov = {
        "model_id": MODEL_ID, "revision": revision,
        "embedding_call": "Siglip2Model.get_image_features (pooled image embedding)",
        "dtype_inference": "bfloat16 (CPU)", "dtype_saved": "float32",
        "embedding_dim": int(X.shape[1]) if X.size else None,
        "preprocessing": "AutoProcessor defaults for the checkpoint (NaFlex native-aspect patchification)",
        "processor_config": {k: v for k, v in processor.image_processor.to_dict().items()
                             if not k.startswith("_")},
        "n_embedded": len(keys), "n_failures": len(failures), "failures": failures,
        "row_order": "sorted by (source, filename), deterministic",
        "versions": {p: md.version(p) for p in
                     ["torch", "transformers", "numpy", "pillow", "huggingface_hub"]},
        "python": platform.python_version(), "device": "cpu",
        "manifest": MANIFEST, "cohort_filter": "eligible_curation_classifier == True",
        "timestamp_unix": int(time.time()),
    }
    json.dump(prov, open(os.path.join(OUTDIR, TAG + suffix + ".provenance.json"), "w"), indent=2)
    print(f"saved {X.shape} -> {TAG + suffix}.npz | failures={len(failures)}")

if __name__ == "__main__":
    main()
