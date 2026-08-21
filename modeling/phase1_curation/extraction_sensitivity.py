"""Extraction-sensitivity checks for the MUSIQ ablation (run AFTER extraction).

Purpose: quantify whether the two disclosed extraction deviations (bf16 autocast,
>4 MP downscale guard) could plausibly affect the ablation conclusions. These
results are diagnostics only — they feed no model selection and nothing here is
tuned on test performance.

Sections written to reports/extraction_sensitivity.json:
  1. downscale_guard      — n/% of images hit by the 4 MP cap, by label/source/split
  2. bf16_vs_fp32         — stratified sample (>=50; source x label x size x
                            predicted-quality strata from val+test, which have frozen
                            primary predictions): fp32 rescore (same 4 MP guard) vs
                            stored bf16 scores; mean/median/max |delta|, Pearson,
                            Spearman, per metric (koniq, ava separately)
  3. bf16_reproducibility — fresh bf16 rescore of 8 sampled images vs stored values
  4. cap_sensitivity      — (a) 4-8 MP images: native-res bf16 vs stored 4 MP bf16
                            (b) >8 MP images (native unsafe on 11 GB box): 2 MP bf16
                                vs stored 4 MP bf16

Usage: python3 extraction_sensitivity.py
"""
import os, csv, json, math
from collections import defaultdict
import numpy as np
import multiprocessing as mp

BASE = "/home/sasenefrem/Art_Deco/modeling/phase1_curation"
MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
EMB = os.path.join(BASE, "embeddings")
SEED = 42
NPROC = 4
THREADS = 2

_METRICS = None


def _init():
    global _METRICS
    import torch
    torch.set_num_threads(THREADS)
    import pyiqa
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    _METRICS = {n: pyiqa.create_metric(n, device="cpu") for n in ("musiq", "musiq-ava")}


def _score(task):
    """task = (key, image_path, mp_native, cap_mp_or_None, dtype)"""
    key, path, mpx, cap, dtype = task
    import torch
    from PIL import Image
    import numpy as np
    try:
        if cap is not None and mpx > cap:
            img = Image.open(path).convert("RGB")
            s = (cap / mpx) ** 0.5
            img = img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))),
                             Image.LANCZOS)
            inp = torch.from_numpy(np.asarray(img, np.float32) / 255.0).permute(2, 0, 1).unsqueeze(0)
        else:
            inp = path
        with torch.inference_mode():
            if dtype == "bf16":
                with torch.autocast("cpu", dtype=torch.bfloat16):
                    return key, float(_METRICS["musiq"](inp).item()), float(_METRICS["musiq-ava"](inp).item()), None
            return key, float(_METRICS["musiq"](inp).item()), float(_METRICS["musiq-ava"](inp).item()), None
    except Exception as e:
        return key, None, None, f"{type(e).__name__}: {str(e)[:150]}"


def diff_stats(pairs):
    """pairs: list of (stored, fresh) tuples."""
    a = np.array([p[0] for p in pairs], float)
    b = np.array([p[1] for p in pairs], float)
    d = np.abs(a - b)
    from scipy import stats as sps
    return {"n": len(d),
            "mean_abs_diff": round(float(d.mean()), 4),
            "median_abs_diff": round(float(np.median(d)), 4),
            "max_abs_diff": round(float(d.max()), 4),
            "pearson": round(float(sps.pearsonr(a, b)[0]), 6) if len(d) > 2 else None,
            "spearman": round(float(sps.spearmanr(a, b)[0]), 6) if len(d) > 2 else None}


def main():
    rng = np.random.RandomState(SEED)
    rows = {f"{r['source']}|{r['filename']}": r
            for r in csv.DictReader(open(MANIFEST)) if r["eligible_curation_classifier"] == "True"}
    # stored bf16 scores from the extraction checkpoints
    stored = {}
    for fn in os.listdir(EMB):
        if fn.startswith("musiq_ckpt_shard") and fn.endswith(".jsonl"):
            for line in open(os.path.join(EMB, fn)):
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if "koniq" in rec:
                    stored[rec["key"]] = rec
    print(f"stored scores: {len(stored)}/{len(rows)}")

    OUT = {"note": "Diagnostics only; no model selection or extraction tuning uses these results.",
           "stored_n": len(stored)}

    # ---- 1. downscale guard breakdown ----
    def breakdown(keyf):
        t = defaultdict(lambda: [0, 0])
        for k, rec in stored.items():
            g = keyf(rows[k])
            t[g][1] += 1
            t[g][0] += "resized_from_mp" in rec
        return {g: {"resized": v[0], "n": v[1], "pct": round(100 * v[0] / v[1], 2)}
                for g, v in sorted(t.items())}
    OUT["downscale_guard"] = {
        "cap_mp": 4.0,
        "overall": breakdown(lambda r: "all")["all"],
        "by_label": breakdown(lambda r: r["label"]),
        "by_source": breakdown(lambda r: r["source"]),
        "by_split": breakdown(lambda r: r["split"]),
    }

    # ---- 2. bf16 vs fp32 stratified sample ----
    preds = {r["key"]: float(r["p_lr"]) for r in csv.DictReader(
        open(os.path.join(BASE, "reports", "siglip2_predictions.csv")))}
    vt = [k for k in stored if k in preds]  # val+test rows (have frozen primary predictions)
    mps = {k: float(rows[k]["width"]) * float(rows[k]["height"]) / 1e6 for k in stored}
    med_mp = float(np.median([mps[k] for k in vt]))
    med_p = float(np.median([preds[k] for k in vt]))
    cells = defaultdict(list)
    for k in vt:
        cells[(rows[k]["source"], rows[k]["label"],
               "large" if mps[k] > med_mp else "small",
               "high_p" if preds[k] >= med_p else "low_p")].append(k)
    sample = []
    for c in sorted(cells):
        ks = sorted(cells[c])
        take = rng.choice(len(ks), size=min(2, len(ks)), replace=False)
        sample += [ks[i] for i in take]
    if len(sample) < 50:
        rest = sorted(set(vt) - set(sample))
        extra = rng.choice(len(rest), size=50 - len(sample), replace=False)
        sample += [rest[i] for i in extra]
    OUT["bf16_vs_fp32_sample"] = {"n": len(sample), "strata_cells_covered": len(cells),
                                  "median_mp_cut": round(med_mp, 2), "median_p_cut": round(med_p, 3)}
    tasks = [(k, rows[k]["image_path"], mps[k], 4.0, "fp32") for k in sample]

    # ---- 3. bf16 reproducibility (8 of the sampled images, fresh bf16) ----
    repro_keys = [sample[i] for i in rng.choice(len(sample), size=8, replace=False)]
    tasks += [(f"REPRO|{k}", rows[k]["image_path"], mps[k], 4.0, "bf16") for k in repro_keys]

    # ---- 4. cap sensitivity ----
    mid = sorted([k for k in stored if 4.0 < mps[k] <= 8.0])       # native safe
    big = sorted([k for k in stored if mps[k] > 8.0])              # native unsafe
    mid_sample = [mid[i] for i in rng.choice(len(mid), size=min(16, len(mid)), replace=False)] if mid else []
    tasks += [(f"NATIVE|{k}", rows[k]["image_path"], mps[k], None, "bf16") for k in mid_sample]
    tasks += [(f"CAP2|{k}", rows[k]["image_path"], mps[k], 2.0, "bf16") for k in big]
    OUT["cap_sensitivity_setup"] = {
        "n_gt4mp": len(mid) + len(big), "n_4to8mp": len(mid), "n_gt8mp": len(big),
        "native_sample_n": len(mid_sample),
        "note": ">8 MP cannot run natively on this 11 GB box (attention memory); "
                "2 MP vs 4 MP bounds the cap effect for those instead."}

    print(f"scoring {len(tasks)} rescore tasks on {NPROC} workers...")
    with mp.Pool(NPROC, initializer=_init) as pool:
        results = dict()
        for key, kq, av, err in pool.imap_unordered(_score, tasks):
            results[key] = (kq, av, err)
            if len(results) % 20 == 0:
                print(f"  {len(results)}/{len(tasks)}", flush=True)
    errs = {k: v[2] for k, v in results.items() if v[2]}
    if errs:
        OUT["rescore_errors"] = errs

    def collect(prefix, keys):
        pk, pa = [], []
        for k in keys:
            rk = f"{prefix}|{k}" if prefix else k
            if rk in results and results[rk][2] is None:
                pk.append((stored[k]["koniq"], results[rk][0]))
                pa.append((stored[k]["ava"], results[rk][1]))
        return pk, pa

    pk, pa = collect("", sample)
    OUT["bf16_vs_fp32"] = {"koniq": diff_stats(pk), "ava": diff_stats(pa),
                           "direction": "stored bf16 vs fresh fp32 (same 4 MP guard) — isolates dtype"}
    pk, pa = collect("REPRO", repro_keys)
    OUT["bf16_reproducibility"] = {"koniq": diff_stats(pk), "ava": diff_stats(pa)}
    if mid_sample:
        pk, pa = collect("NATIVE", mid_sample)
        OUT["cap_native_vs_4mp"] = {"koniq": diff_stats(pk), "ava": diff_stats(pa),
                                    "direction": "stored 4 MP bf16 vs native-res bf16 (4-8 MP images)"}
    if big:
        pk, pa = collect("CAP2", big)
        OUT["cap_2mp_vs_4mp"] = {"koniq": diff_stats(pk), "ava": diff_stats(pa),
                                 "direction": "stored 4 MP bf16 vs 2 MP bf16 (>8 MP images)",
                                 "per_image": [
                                     {"key": k, "mp": round(mps[k], 1),
                                      "koniq_4mp": stored[k]["koniq"], "koniq_2mp": results[f"CAP2|{k}"][0],
                                      "ava_4mp": stored[k]["ava"], "ava_2mp": results[f"CAP2|{k}"][1]}
                                     for k in big if results.get(f"CAP2|{k}", (None, None, "x"))[2] is None]}

    json.dump(OUT, open(os.path.join(BASE, "reports", "extraction_sensitivity.json"), "w"), indent=2)
    print(json.dumps({k: v for k, v in OUT.items()
                      if k in ("downscale_guard", "bf16_vs_fp32", "bf16_reproducibility",
                               "cap_native_vs_4mp", "cap_2mp_vs_4mp")}, indent=2))


if __name__ == "__main__":
    main()
