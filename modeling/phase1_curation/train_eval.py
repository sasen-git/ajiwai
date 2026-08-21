"""Phase 1 — train + evaluate the auto-curation classifier on frozen SigLIP 2 embeddings.

Protocol (per approved spec):
  - Cohort: eligible_curation_classifier == True (3,606; strong vs weak; people excluded).
  - Splits from dataset/v2 manifest, used as-is. TEST IS SEALED until model+hyperparams
    are selected on train/val only; selected models are then refit on train+val and
    evaluated once on test.
  - Primary models see ONLY image embeddings. source/filenames/paths/urls/likes/titles/
    captions/tags/ids/dup fields/split fields are never inputs; source is used only for
    diagnostics, stratification, weighting experiments, evaluation.
  - Models: majority baseline, source-only diagnostic baseline, L2 logistic regression,
    LightGBM. Optional source-balanced weighting variants (diagnostic).
  - Metrics: acc, balanced acc, AUROC, AP, precision, recall, F1, Brier, ECE(10-bin);
    pooled + macro-across-sources + per-source + 4 LOSO folds.
  - 95% CIs by bootstrapping split_group_id (groups, not images), 1000 reps.
  - Threshold table on VAL (selection), reported on TEST at chosen thresholds.
  - Linear source-prediction probe on embeddings quantifies source encoding.

Outputs under modeling/phase1_curation/:
  models/*.joblib, reports/metrics.json, reports/threshold_table.csv,
  reports/loso_metrics.json, reports/source_probe.json, reports/predictions.csv
"""
import os, csv, json, argparse
from collections import Counter, defaultdict
import numpy as np
import joblib
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import Pipeline
from sklearn.metrics import (accuracy_score, balanced_accuracy_score, roc_auc_score,
                             average_precision_score, precision_score, recall_score,
                             f1_score, brier_score_loss)
import lightgbm as lgb

BASE = "/home/sasenefrem/Art_Deco/modeling/phase1_curation"
MANIFEST = "/home/sasenefrem/Art_Deco/dataset/v2/manifest.csv"
SEED = 42
N_BOOT = 1000
SOURCES = ["ad", "scrape", "tdf", "woi"]

# ---------------- data ----------------
def load(tag):
    d = np.load(os.path.join(BASE, "embeddings", tag + ".npz"), allow_pickle=False)
    X, keys = d["X"], list(d["keys"])
    rows = {f"{r['source']}|{r['filename']}": r for r in csv.DictReader(open(MANIFEST))
            if r["eligible_curation_classifier"] == "True"}
    meta = [rows[k] for k in keys]
    y = np.array([1 if m["label"] == "strong" else 0 for m in meta])
    src = np.array([m["source"] for m in meta])
    grp = np.array([m["split_group_id"] for m in meta])
    spl = np.array([m["split"] for m in meta])
    room = np.array([m["room_group"] for m in meta])
    return X.astype(np.float32), y, src, grp, spl, room, keys

def ece(y, p, bins=10):
    edges = np.linspace(0, 1, bins + 1)
    e, n = 0.0, len(y)
    for i in range(bins):
        m = (p >= edges[i]) & (p < edges[i + 1] if i < bins - 1 else p <= edges[i + 1])
        if m.sum() == 0: continue
        e += m.sum() / n * abs(y[m].mean() - p[m].mean())
    return e

def metric_suite(y, p, thr=0.5):
    yhat = (p >= thr).astype(int)
    out = {
        "n": int(len(y)),
        "accuracy": accuracy_score(y, yhat),
        "balanced_accuracy": balanced_accuracy_score(y, yhat),
        "precision": precision_score(y, yhat, zero_division=0),
        "recall": recall_score(y, yhat, zero_division=0),
        "f1": f1_score(y, yhat, zero_division=0),
        "brier": brier_score_loss(y, p),
        "ece": ece(y, p),
    }
    out["auroc"] = roc_auc_score(y, p) if len(set(y)) > 1 else float("nan")
    out["ap"] = average_precision_score(y, p) if len(set(y)) > 1 else float("nan")
    return {k: (round(v, 4) if isinstance(v, float) else v) for k, v in out.items()}

def eval_views(y, p, src):
    views = {"pooled": metric_suite(y, p)}
    per = {}
    for s in SOURCES:
        m = src == s
        if m.sum(): per[s] = metric_suite(y[m], p[m])
    views["per_source"] = per
    keys = [k for k in per[SOURCES[0]] if k != "n"]
    views["macro"] = {k: round(float(np.nanmean([per[s][k] for s in per])), 4) for k in keys}
    return views

def bootstrap_ci(y, p, src, grp, n_boot=N_BOOT, seed=SEED):
    """95% CI by resampling split_group_id (groups, not images)."""
    rng = np.random.RandomState(seed)
    ugrp = np.unique(grp)
    gidx = {g: np.where(grp == g)[0] for g in ugrp}
    stats = defaultdict(list)
    for _ in range(n_boot):
        take = rng.choice(ugrp, size=len(ugrp), replace=True)
        idx = np.concatenate([gidx[g] for g in take])
        yb, pb, sb = y[idx], p[idx], src[idx]
        if len(set(yb)) < 2: continue
        m = metric_suite(yb, pb)
        for k, v in m.items():
            if k != "n": stats[f"pooled.{k}"].append(v)
        per = {}
        for s in set(sb):
            ms = sb == s
            if ms.sum() and len(set(yb[ms])) > 1:
                per[s] = metric_suite(yb[ms], pb[ms])
        if per:
            for k in ("accuracy", "balanced_accuracy", "auroc"):
                stats[f"macro.{k}"].append(float(np.nanmean([per[s][k] for s in per])))
    return {k: [round(float(np.percentile(v, 2.5)), 4), round(float(np.percentile(v, 97.5)), 4)]
            for k, v in stats.items()}

# ---------------- models ----------------
def make_lr(C):
    return Pipeline([("sc", StandardScaler()),
                     ("lr", LogisticRegression(C=C, max_iter=3000, random_state=SEED))])

def make_lgbm(params):
    return lgb.LGBMClassifier(random_state=SEED, n_jobs=8, verbose=-1, **params)

def src_weights(src):
    cnt = Counter(src)
    return np.array([len(src) / (len(cnt) * cnt[s]) for s in src])

def fit_predict(model, Xtr, ytr, Xev, w=None):
    model.fit(Xtr, ytr, **({"lr__sample_weight": w} if w is not None and isinstance(model, Pipeline)
                            else {"sample_weight": w} if w is not None else {}))
    return model.predict_proba(Xev)[:, 1]

# ---------------- main ----------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="siglip2_so400m_naflex")
    ap.add_argument("--outprefix", default="siglip2")
    args = ap.parse_args()
    X, y, src, grp, spl, room, keys = load(args.tag)
    tr, va, te = spl == "train", spl == "val", spl == "test"
    print(f"loaded {X.shape}; train/val/test = {tr.sum()}/{va.sum()}/{te.sum()}")
    assert len(X) == 3606

    R = {"embedding_tag": args.tag, "seed": SEED, "n_boot": N_BOOT}

    # --- baselines ---
    maj = float(y[tr].mean() >= 0.5)
    p_maj_va = np.full(va.sum(), y[tr].mean())     # prob = train prevalence
    p_maj_te = np.full(te.sum(), y[tr].mean())
    R["baseline_majority"] = {"val": eval_views(y[va], p_maj_va, src[va]),
                              "test": eval_views(y[te], p_maj_te, src[te])}
    smaj = {s: float(np.round(y[tr & (src == s)].mean())) for s in SOURCES}
    srate = {s: float(y[tr & (src == s)].mean()) for s in SOURCES}
    p_src_va = np.array([srate[s] for s in src[va]])
    p_src_te = np.array([srate[s] for s in src[te]])
    R["baseline_source_only"] = {"train_source_rates": srate,
                                 "val": eval_views(y[va], p_src_va, src[va]),
                                 "test": eval_views(y[te], p_src_te, src[te])}

    # --- model selection on train/val ONLY ---
    sel = {}
    for C in [0.003, 0.01, 0.03, 0.1, 0.3, 1.0]:
        p = fit_predict(make_lr(C), X[tr], y[tr], X[va])
        sel[f"lr_C={C}"] = roc_auc_score(y[va], p)
    lgb_grid = [
        {"n_estimators": 300, "learning_rate": 0.05, "num_leaves": 15, "min_child_samples": 40,
         "subsample": 0.8, "subsample_freq": 1, "colsample_bytree": 0.5, "reg_lambda": 1.0},
        {"n_estimators": 500, "learning_rate": 0.03, "num_leaves": 31, "min_child_samples": 20,
         "subsample": 0.8, "subsample_freq": 1, "colsample_bytree": 0.3, "reg_lambda": 1.0},
        {"n_estimators": 300, "learning_rate": 0.05, "num_leaves": 63, "min_child_samples": 20,
         "subsample": 0.9, "subsample_freq": 1, "colsample_bytree": 0.7, "reg_lambda": 0.1},
    ]
    for i, g in enumerate(lgb_grid):
        p = fit_predict(make_lgbm(g), X[tr], y[tr], X[va])
        sel[f"lgbm_{i}"] = roc_auc_score(y[va], p)
    R["selection_val_auroc"] = {k: round(v, 4) for k, v in sel.items()}
    bestC = float(max((k for k in sel if k.startswith("lr_")), key=lambda k: sel[k]).split("=")[1])
    besti = int(max((k for k in sel if k.startswith("lgbm_")), key=lambda k: sel[k]).split("_")[1])
    R["selected"] = {"lr_C": bestC, "lgbm_params": lgb_grid[besti]}
    print("selected:", R["selected"], "| val AUROCs:", R["selection_val_auroc"])

    # --- refit on train+val; SEALED test evaluated once ---
    trva = tr | va
    finals = {}
    for name, mk, wtd in [("lr", lambda: make_lr(bestC), False),
                          ("lgbm", lambda: make_lgbm(lgb_grid[besti]), False),
                          ("lr_srcbal", lambda: make_lr(bestC), True),
                          ("lgbm_srcbal", lambda: make_lgbm(lgb_grid[besti]), True)]:
        m = mk()
        w = src_weights(src[trva]) if wtd else None
        p_va = fit_predict(mk(), X[tr], y[tr], X[va],
                           src_weights(src[tr]) if wtd else None)   # val view: fit on train
        p_te = fit_predict(m, X[trva], y[trva], X[te], w)           # test view: fit train+val
        finals[name] = {"val": eval_views(y[va], p_va, src[va]),
                        "test": eval_views(y[te], p_te, src[te]),
                        "test_ci": bootstrap_ci(y[te], p_te, src[te], grp[te])}
        joblib.dump(m, os.path.join(BASE, "models", f"{args.outprefix}_{name}.joblib"))
        finals[name]["_p_va"], finals[name]["_p_te"] = p_va, p_te
    R["models"] = {k: {kk: vv for kk, vv in v.items() if not kk.startswith("_")}
                   for k, v in finals.items()}

    # --- LOSO diagnostic (selected hyperparams, no per-fold tuning) ---
    loso = {}
    for s in SOURCES:
        hold = src == s
        for name, mk in [("lr", lambda: make_lr(bestC)), ("lgbm", lambda: make_lgbm(lgb_grid[besti])),
                         ("lr_srcbal", lambda: make_lr(bestC))]:
            w = src_weights(src[~hold]) if name.endswith("srcbal") else None
            p = fit_predict(mk(), X[~hold], y[~hold], X[hold], w)
            loso.setdefault(name, {})[s] = metric_suite(y[hold], p)
    for name in loso:
        vals = loso[name]
        loso[name]["macro"] = {k: round(float(np.nanmean([vals[s][k] for s in SOURCES])), 4)
                               for k in vals[SOURCES[0]] if k != "n"}
    R["loso"] = loso
    json.dump(loso, open(os.path.join(BASE, "reports", f"{args.outprefix}_loso_metrics.json"), "w"), indent=2)

    # --- linear source probe on embeddings ---
    probe = Pipeline([("sc", StandardScaler()),
                      ("lr", LogisticRegression(C=0.1, max_iter=3000, random_state=SEED))])
    probe.fit(X[tr], src[tr])
    acc_va, acc_te = probe.score(X[va], src[va]), probe.score(X[te], src[te])
    maj_src = Counter(src[tr]).most_common(1)[0][1] / tr.sum()
    R["source_probe"] = {"probe": "linear (scaled) multinomial LR C=0.1 on embeddings",
                         "val_acc": round(acc_va, 4), "test_acc": round(acc_te, 4),
                         "majority_source_baseline": round(maj_src, 4)}
    json.dump(R["source_probe"], open(os.path.join(BASE, "reports", f"{args.outprefix}_source_probe.json"), "w"), indent=2)

    # --- threshold table (chosen on VAL, reported on TEST), best unweighted model by val AUROC ---
    bestname = max(("lr", "lgbm"), key=lambda n: finals[n]["val"]["pooled"]["auroc"])
    R["threshold_model"] = bestname
    p_va, p_te = finals[bestname]["_p_va"], finals[bestname]["_p_te"]
    rows_out = []
    def thr_row(kind, thr):
        out = {"model": bestname, "kind": kind, "threshold": round(float(thr), 4)}
        for split, pp, yy in [("val", p_va, y[va]), ("test", p_te, y[te])]:
            if kind == "auto_accept":
                m = pp >= thr
                prec = yy[m].mean() if m.sum() else float("nan")
                rec = (yy[m].sum() / yy.sum()) if yy.sum() else float("nan")
                out[f"{split}_precision"] = round(float(prec), 4)
                out[f"{split}_recall_of_strong"] = round(float(rec), 4)
                out[f"{split}_coverage"] = round(float(m.mean()), 4)
            else:
                m = pp <= thr
                npv = (1 - yy[m]).mean() if m.sum() else float("nan")
                spec = ((1 - yy)[m].sum() / (1 - yy).sum()) if (1 - yy).sum() else float("nan")
                out[f"{split}_npv"] = round(float(npv), 4)
                out[f"{split}_specificity_captured"] = round(float(spec), 4)
                out[f"{split}_coverage"] = round(float(m.mean()), 4)
        return out
    # auto-accept thresholds achieving target precision on VAL
    order = np.argsort(-p_va); yv = y[va][order]; pv = p_va[order]
    cum_prec = np.cumsum(yv) / np.arange(1, len(yv) + 1)
    for target in (0.80, 0.85, 0.90, 0.95):
        ok = np.where(cum_prec >= target)[0]
        if len(ok):
            thr = pv[ok[-1]]
            r = thr_row("auto_accept", thr); r["target_precision"] = target
            rows_out.append(r)
        else:
            rows_out.append({"model": bestname, "kind": "auto_accept", "target_precision": target,
                             "threshold": None, "note": "unachievable on val"})
    # auto-reject thresholds achieving target NPV on VAL
    order = np.argsort(p_va); yv = y[va][order]; pv = p_va[order]
    cum_npv = np.cumsum(1 - yv) / np.arange(1, len(yv) + 1)
    for target in (0.80, 0.85, 0.90, 0.95):
        ok = np.where(cum_npv >= target)[0]
        if len(ok):
            thr = pv[ok[-1]]
            r = thr_row("auto_reject", thr); r["target_npv"] = target
            rows_out.append(r)
    with open(os.path.join(BASE, "reports", f"{args.outprefix}_threshold_table.csv"), "w", newline="") as f:
        cols = sorted({k for r in rows_out for k in r})
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader()
        for r in rows_out: w.writerow(r)
    R["threshold_table"] = rows_out

    # --- persist predictions for error analysis ---
    with open(os.path.join(BASE, "reports", f"{args.outprefix}_predictions.csv"), "w", newline="") as f:
        w = csv.writer(f); w.writerow(["key", "split", "source", "room_group", "y", "p_" + bestname])
        pcol = np.full(len(y), np.nan)
        pcol[va] = finals[bestname]["_p_va"]; pcol[te] = finals[bestname]["_p_te"]
        for i, k in enumerate(keys):
            if va[i] or te[i]:
                w.writerow([k, spl[i], src[i], room[i], int(y[i]), round(float(pcol[i]), 5)])

    json.dump(R, open(os.path.join(BASE, "reports", f"{args.outprefix}_metrics.json"), "w"), indent=2)
    print(json.dumps({"selected": R["selected"],
                      "test_pooled": {k: R["models"][k]["test"]["pooled"] for k in R["models"]},
                      "test_macro": {k: R["models"][k]["test"]["macro"] for k in R["models"]},
                      "source_probe": R["source_probe"],
                      "loso_macro": {k: loso[k]["macro"] for k in loso}}, indent=2))

if __name__ == "__main__":
    main()
