"""Phase 1 ablations — general aesthetic/technical quality vs Ajiwai curated room-quality.

Feature sets (identical splits/eval as train_eval.py):
  A  siglip     SigLIP 2 embeddings alone (reference; from train_eval.py)
  B  musiq      MUSIQ scores alone (technical/aesthetic quality)
  C  siglip+musiq
  (HPSv3 ablations are HARDWARE-DEFERRED on this machine: 7B VLM needs ~15 GB;
   box has 11 GB RAM and no GPU. Documented in findings, not silently skipped.)

MUSIQ provenance: pyiqa PyTorch port of the official Google checkpoints
(third-party port; official stack is TF/JAX which is not installed here).
Scores: musiq-koniq (technical IQA) + musiq-ava (aesthetic) -> 2 features.

Usage: python3 ablations.py [--extract-only|--eval-only]
"""
import os, csv, json, time, argparse
import importlib.metadata as md
import numpy as np
from PIL import Image

BASE = "/home/sasenefrem/Art_Deco/modeling/phase1_curation"
MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
SEED = 42
Image.MAX_IMAGE_PIXELS = None

def cohort_rows():
    rows = [r for r in csv.DictReader(open(MANIFEST)) if r["eligible_curation_classifier"] == "True"]
    rows.sort(key=lambda r: (r["source"], r["filename"]))
    return rows

def extract_musiq():
    import torch, pyiqa
    rows = cohort_rows()
    metrics = {name: pyiqa.create_metric(name, device="cpu") for name in ("musiq", "musiq-ava")}
    torch.set_num_threads(max(1, os.cpu_count() - 2))
    keys, feats, failures = [], [], []
    t0 = time.time()
    with torch.inference_mode():
        for i, r in enumerate(rows):
            try:
                # pyiqa accepts file paths directly (handles resize per official preproc)
                scores = [float(metrics[n](r["image_path"]).item()) for n in metrics]
                feats.append(scores); keys.append(f"{r['source']}|{r['filename']}")
            except Exception as e:
                failures.append({"filename": r["filename"], "source": r["source"], "error": str(e)[:200]})
            if (i + 1) % 200 == 0:
                rate = (i + 1) / (time.time() - t0)
                print(f"  {i+1}/{len(rows)}  {rate:.2f} img/s  eta {((len(rows)-i-1)/rate)/60:.0f} min", flush=True)
    X = np.array(feats, np.float32)
    np.savez_compressed(os.path.join(BASE, "embeddings", "musiq_scores.npz"),
                        X=X, keys=np.array(keys))
    prov = {
        "features": ["musiq-koniq (technical IQA, pyiqa name 'musiq')", "musiq-ava (aesthetic)"],
        "implementation": "pyiqa PyTorch port of official Google MUSIQ checkpoints "
                          "(THIRD-PARTY PORT; official TF/JAX stack not installed on this box)",
        "versions": {p: md.version(p) for p in ("pyiqa", "torch")},
        "n": len(keys), "failures": failures, "timestamp_unix": int(time.time()),
    }
    json.dump(prov, open(os.path.join(BASE, "embeddings", "musiq_scores.provenance.json"), "w"), indent=2)
    print(f"saved musiq {X.shape}, failures={len(failures)}")

def evaluate():
    import train_eval as TE
    Xs, y, src, grp, spl, room, keys = TE.load("siglip2_so400m_naflex")
    dm = np.load(os.path.join(BASE, "embeddings", "musiq_scores.npz"))
    mkeys = {k: i for i, k in enumerate(dm["keys"])}
    keep = np.array([k in mkeys for k in keys])
    Xm = np.stack([dm["X"][mkeys[k]] for k, kp in zip(keys, keep) if kp])
    if not keep.all():
        print(f"note: {int((~keep).sum())} rows missing MUSIQ scores; evaluated on intersection")
    Xs, y, src, grp, spl = Xs[keep], y[keep], src[keep], grp[keep], spl[keep]
    tr, va, te = spl == "train", spl == "val", spl == "test"
    trva = tr | va

    R = json.load(open(os.path.join(BASE, "reports", "siglip2_metrics.json")))
    bestC, lgbp = R["selected"]["lr_C"], R["selected"]["lgbm_params"]

    sets = {"musiq_alone": Xm, "siglip_plus_musiq": np.concatenate([Xs, Xm], axis=1)}
    out = {"reference_siglip_alone": {m: R["models"][m]["test"] for m in ("lr", "lgbm")},
           "hpsv3": "HARDWARE-DEFERRED: 7B VLM (~15 GB bf16) infeasible on 11 GB-RAM CPU-only box; "
                    "run when GPU available. Ablations siglip+hpsv3 and siglip+both pending."}
    for name, Xf in sets.items():
        res = {}
        for mn, mk in (("lr", lambda: TE.make_lr(bestC)), ("lgbm", lambda: TE.make_lgbm(lgbp))):
            p_va = TE.fit_predict(mk(), Xf[tr], y[tr], Xf[va])
            p_te = TE.fit_predict(mk(), Xf[trva], y[trva], Xf[te])
            res[mn] = {"val": TE.eval_views(y[va], p_va, src[va]),
                       "test": TE.eval_views(y[te], p_te, src[te])}
        out[name] = res
    # descriptive: MUSIQ score distributions by label (does tech quality separate classes?)
    out["musiq_distribution"] = {
        "koniq_mean_strong": round(float(Xm[y == 1, 0].mean()), 3),
        "koniq_mean_weak": round(float(Xm[y == 0, 0].mean()), 3),
        "ava_mean_strong": round(float(Xm[y == 1, 1].mean()), 3),
        "ava_mean_weak": round(float(Xm[y == 0, 1].mean()), 3),
    }
    json.dump(out, open(os.path.join(BASE, "reports", "ablations.json"), "w"), indent=2)
    print(json.dumps({k: (v if isinstance(v, str) else
                          {m: v[m]["test"]["pooled"]["auroc"] for m in ("lr", "lgbm")} if k in sets else v)
                      for k, v in out.items() if k != "reference_siglip_alone"}, indent=2))

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--extract-only", action="store_true")
    ap.add_argument("--eval-only", action="store_true")
    a = ap.parse_args()
    if not a.eval_only: extract_musiq()
    if not a.extract_only: evaluate()
