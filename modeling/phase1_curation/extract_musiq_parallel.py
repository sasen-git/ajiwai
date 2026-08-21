"""Resumable, sharded MUSIQ extraction (koniq + ava) for the Phase 1 cohort.

Replaces the extraction half of ablations.py after the 2026-08-16 run died at
~1400/3606 with no checkpoint (single process, saved only at the end, and an
unbounded full-resolution branch that needs ~46 GB attention for the 35 MP
outlier). Differences from the original extract_musiq(), all disclosed in
provenance:

  1. Checkpointing: each worker appends one JSON line per image to
     embeddings/musiq_ckpt_shard{k}.jsonl and flushes; restart skips done keys
     (union across ALL shard files, so worker count can change between runs).
  2. Parallelism: N worker processes, torch intra-op threads split between them.
  3. Large-image guard: images with area > MAX_MP megapixels are downscaled
     (aspect-preserving, LANCZOS) before scoring; everything else is passed as
     a file path exactly like the original script. MUSIQ's training domain is
     ~1 MP (KonIQ 1024x768), so capping the extreme tail is benign; the
     alternative (max_seq_len_from_original_res) silently truncates the patch
     sequence, i.e. drops the bottom of the image.

Scores are model outputs on the ORIGINAL score scales: musiq-koniq ~[0,100]
(higher = better technical quality), musiq-ava [1,10] (higher = more aesthetic).

Usage:
  python3 extract_musiq_parallel.py            # run/resume extraction, then merge
  python3 extract_musiq_parallel.py --merge-only
"""
import os, sys, csv, json, time, argparse, hashlib
import importlib.metadata as md
import multiprocessing as mp

BASE = "/home/sasenefrem/Art_Deco/modeling/phase1_curation"
MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
EMB = os.path.join(BASE, "embeddings")
NWORKERS = 4
THREADS_PER_WORKER = 2  # 8 physical cores (Ryzen 7840U); SMT oversubscription hurts AVX-heavy inference
MAX_MP = 4.0  # megapixel cap for the full-resolution branch
USE_BF16 = True  # Zen4 avx512_bf16: ~2x faster, score drift <=0.2 on 0-100 scale (benchmarked)


def cohort_rows():
    rows = [r for r in csv.DictReader(open(MANIFEST)) if r["eligible_curation_classifier"] == "True"]
    rows.sort(key=lambda r: (r["source"], r["filename"]))
    return rows


def done_keys():
    done = {}
    for fn in os.listdir(EMB):
        if fn.startswith("musiq_ckpt_shard") and fn.endswith(".jsonl"):
            for line in open(os.path.join(EMB, fn)):
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue  # torn write from a crash; that image just re-runs
                done[rec["key"]] = rec
    return done


def worker(shard, rows, skip):
    import torch
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    torch.set_num_threads(THREADS_PER_WORKER)
    import pyiqa
    metrics = {n: pyiqa.create_metric(n, device="cpu") for n in ("musiq", "musiq-ava")}
    out = open(os.path.join(EMB, f"musiq_ckpt_shard{shard}.jsonl"), "a")
    mine = [r for i, r in enumerate(rows) if i % NWORKERS == shard]
    todo = [r for r in mine if f"{r['source']}|{r['filename']}" not in skip]
    print(f"[shard {shard}] {len(todo)}/{len(mine)} to do", flush=True)
    t0, n0 = time.time(), 0
    with torch.inference_mode():
        for r in todo:
            key = f"{r['source']}|{r['filename']}"
            rec = {"key": key}
            try:
                w, h = int(float(r["width"])), int(float(r["height"]))
                mpx = w * h / 1e6
                if mpx > MAX_MP:
                    img = Image.open(r["image_path"]).convert("RGB")
                    s = (MAX_MP / mpx) ** 0.5
                    img = img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))),
                                     Image.LANCZOS)
                    import numpy as np
                    t = torch.from_numpy(np.asarray(img, np.float32) / 255.0).permute(2, 0, 1).unsqueeze(0)
                    rec["resized_from_mp"] = round(mpx, 2)
                    inp = t
                else:
                    inp = r["image_path"]
                if USE_BF16:
                    with torch.autocast("cpu", dtype=torch.bfloat16):
                        rec["koniq"] = float(metrics["musiq"](inp).item())
                        rec["ava"] = float(metrics["musiq-ava"](inp).item())
                else:
                    rec["koniq"] = float(metrics["musiq"](inp).item())
                    rec["ava"] = float(metrics["musiq-ava"](inp).item())
            except Exception as e:
                rec["error"] = f"{type(e).__name__}: {str(e)[:200]}"
            out.write(json.dumps(rec) + "\n")
            out.flush()
            n0 += 1
            if n0 % 25 == 0:
                rate = n0 / (time.time() - t0)
                print(f"[shard {shard}] {n0}/{len(todo)}  {rate:.3f} img/s  "
                      f"eta {(len(todo) - n0) / rate / 60:.0f} min", flush=True)
    out.close()
    print(f"[shard {shard}] done ({n0} scored)", flush=True)


def merge():
    import numpy as np
    rows = cohort_rows()
    done = done_keys()
    keys, feats, failures, resized = [], [], [], 0
    for r in rows:
        key = f"{r['source']}|{r['filename']}"
        rec = done.get(key)
        if rec is None:
            failures.append({"filename": r["filename"], "source": r["source"], "error": "not scored"})
        elif "error" in rec:
            failures.append({"filename": r["filename"], "source": r["source"], "error": rec["error"]})
        else:
            keys.append(key)
            feats.append([rec["koniq"], rec["ava"]])
            resized += "resized_from_mp" in rec
    X = np.array(feats, np.float32)
    np.savez_compressed(os.path.join(EMB, "musiq_scores.npz"), X=X, keys=np.array(keys))

    def sha256(path):
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()

    hub = os.path.expanduser("~/.cache/torch/hub/pyiqa")
    ckpts = {fn: sha256(os.path.join(hub, fn))
             for fn in sorted(os.listdir(hub)) if fn.startswith("musiq")}
    prov = {
        "features": ["musiq-koniq (technical IQA, pyiqa name 'musiq', score ~0-100, higher=better)",
                     "musiq-ava (aesthetic, score 1-10, higher=better)"],
        "implementation": "pyiqa PyTorch port of official Google MUSIQ checkpoints "
                          "(THIRD-PARTY PORT; official TF/JAX stack not installed on this box)",
        "pyiqa_model_names": ["musiq (pretrained=koniq10k)", "musiq-ava (pretrained=ava)"],
        "checkpoints_sha256": ckpts,
        "checkpoint_source": "https://huggingface.co/chaofengc/IQA-PyTorch-Weights",
        "preprocessing": "pyiqa default: multi-scale ARP (longer side 224 + 384) + full-resolution "
                         f"patch branch; images > {MAX_MP} MP downscaled (ARP, LANCZOS) to {MAX_MP} MP "
                         f"before scoring ({resized} images affected) because the unbounded "
                         "full-res branch OOMs on multi-MP outliers (35 MP max in cohort)",
        "inference_dtype": "bf16 autocast (CPU, avx512_bf16); benchmarked score drift vs fp32 "
                           "<=0.19 koniq (0-100 scale), <=0.02 ava (1-10 scale)" if USE_BF16 else "fp32",
        "versions": {p: md.version(p) for p in ("pyiqa", "torch", "numpy", "pillow")},
        "n": len(keys), "n_resized": resized, "failures": failures,
        "timestamp_unix": int(time.time()),
    }
    json.dump(prov, open(os.path.join(EMB, "musiq_scores.provenance.json"), "w"), indent=2)
    print(f"merged musiq {X.shape}, resized={resized}, failures={len(failures)}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--merge-only", action="store_true")
    a = ap.parse_args()
    if not a.merge_only:
        rows = cohort_rows()
        skip = set(done_keys())
        print(f"cohort {len(rows)}, already done {len(skip)}", flush=True)
        procs = [mp.Process(target=worker, args=(k, rows, skip)) for k in range(NWORKERS)]
        for p in procs:
            p.start()
        for p in procs:
            p.join()
        bad = [p.exitcode for p in procs if p.exitcode != 0]
        if bad:
            print(f"WARNING: {len(bad)} workers exited nonzero {bad}; rerun to resume", flush=True)
            sys.exit(1)
    merge()
