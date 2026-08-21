"""Phase 1 MUSIQ ablation — full prespecified analysis.

Models (frozen dataset/v2 splits, identical protocol to train_eval.py):
  majority | source-only | musiq-only (LR+LGBM) | siglip LR (frozen primary,
  predictions loaded from reports/siglip2_predictions.csv, NOT refit) |
  siglip+musiq (LR+LGBM).

Protocol: scaling/params fit on train (selection) or train+val (final);
hyperparams chosen on VAL ONLY over the same grids as train_eval.py; test
evaluated once per final model; group bootstrap (split_group_id, 1000 reps)
for CIs; paired group bootstrap for the AUROC difference vs the primary.

Outputs: reports/ablations_full.json, reports/ablations_threshold_table.csv,
error_analysis/musiq_overlap_{corrected,new_errors}.csv + contact sheets.

Usage: python3 ablations_full.py [--smoke]   (--smoke: random MUSIQ features,
outputs to scratch dir — code-path test only)
"""
import os, csv, json, math, argparse
from collections import Counter
import numpy as np
from sklearn.metrics import roc_auc_score
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import Pipeline
from scipy import stats as sps
import train_eval as TE

BASE = TE.BASE
SEED, N_BOOT, SOURCES = TE.SEED, TE.N_BOOT, TE.SOURCES
LR_GRID = [0.003, 0.01, 0.03, 0.1, 0.3, 1.0]
LGB_GRID = [
    {"n_estimators": 300, "learning_rate": 0.05, "num_leaves": 15, "min_child_samples": 40,
     "subsample": 0.8, "subsample_freq": 1, "colsample_bytree": 0.5, "reg_lambda": 1.0},
    {"n_estimators": 500, "learning_rate": 0.03, "num_leaves": 31, "min_child_samples": 20,
     "subsample": 0.8, "subsample_freq": 1, "colsample_bytree": 0.3, "reg_lambda": 1.0},
    {"n_estimators": 300, "learning_rate": 0.05, "num_leaves": 63, "min_child_samples": 20,
     "subsample": 0.9, "subsample_freq": 1, "colsample_bytree": 0.7, "reg_lambda": 0.1},
]
ACCEPT_TARGETS = (0.90, 0.95)
REJECT_TARGETS = (0.90, 0.95)


# ---------- shared helpers ----------
def select_and_final(Xf, y, spl, name):
    """Val-only hyperparam selection over the train_eval grids; refit train+val;
    return dict with selection trace, val preds (train-fit), test preds (train+val-fit)."""
    tr, va, te = spl == "train", spl == "val", spl == "test"
    sel = {}
    for C in LR_GRID:
        sel[f"lr_C={C}"] = roc_auc_score(y[va], TE.fit_predict(TE.make_lr(C), Xf[tr], y[tr], Xf[va]))
    for i, g in enumerate(LGB_GRID):
        sel[f"lgbm_{i}"] = roc_auc_score(y[va], TE.fit_predict(TE.make_lgbm(g), Xf[tr], y[tr], Xf[va]))
    bestC = float(max((k for k in sel if k.startswith("lr_")), key=lambda k: sel[k]).split("=")[1])
    besti = int(max((k for k in sel if k.startswith("lgbm_")), key=lambda k: sel[k]).split("_")[1])
    out = {"selection_val_auroc": {k: round(v, 4) for k, v in sel.items()},
           "selected": {"lr_C": bestC, "lgbm_params": LGB_GRID[besti]}}
    trva = tr | va
    for mn, mk in (("lr", lambda: TE.make_lr(bestC)), ("lgbm", lambda: TE.make_lgbm(LGB_GRID[besti]))):
        p_va = TE.fit_predict(mk(), Xf[tr], y[tr], Xf[va])
        p_te = TE.fit_predict(mk(), Xf[trva], y[trva], Xf[te])
        out[mn] = {"p_va": p_va, "p_te": p_te}
    print(f"[{name}] selected lr_C={bestC} lgbm_{besti}", flush=True)
    return out


def loso_eval(Xf, y, src, bestC, lgbp, models=("lr", "lgbm")):
    loso = {}
    for s in SOURCES:
        hold = src == s
        for mn in models:
            mk = (lambda: TE.make_lr(bestC)) if mn == "lr" else (lambda: TE.make_lgbm(lgbp))
            p = TE.fit_predict(mk(), Xf[~hold], y[~hold], Xf[hold])
            loso.setdefault(mn, {})[s] = TE.metric_suite(y[hold], p)
    for mn in loso:
        loso[mn]["macro"] = {k: round(float(np.nanmean([loso[mn][s][k] for s in SOURCES])), 4)
                             for k in loso[mn][SOURCES[0]] if k != "n"}
    return loso


def full_report(y, spl, src, grp, p_va, p_te):
    va, te = spl == "val", spl == "test"
    return {"val": TE.eval_views(y[va], p_va, src[va]),
            "test": TE.eval_views(y[te], p_te, src[te]),
            "test_ci": TE.bootstrap_ci(y[te], p_te, src[te], grp[te])}


def paired_auroc_diff(y, p_base, p_new, src, grp, n_boot=N_BOOT, seed=SEED):
    """Group-bootstrap CI for AUROC(new) - AUROC(base), pooled and macro."""
    rng = np.random.RandomState(seed)
    ugrp = np.unique(grp)
    gidx = {g: np.where(grp == g)[0] for g in ugrp}
    dp, dm = [], []
    for _ in range(n_boot):
        take = rng.choice(ugrp, size=len(ugrp), replace=True)
        idx = np.concatenate([gidx[g] for g in take])
        yb = y[idx]
        if len(set(yb)) < 2:
            continue
        dp.append(roc_auc_score(yb, p_new[idx]) - roc_auc_score(yb, p_base[idx]))
        mb, mn_ = [], []
        for s in set(src[idx]):
            ms = src[idx] == s
            if ms.sum() and len(set(yb[ms])) > 1:
                mb.append(roc_auc_score(yb[ms], p_base[idx][ms]))
                mn_.append(roc_auc_score(yb[ms], p_new[idx][ms]))
        if mb:
            dm.append(float(np.mean(mn_)) - float(np.mean(mb)))
    def ci(v):
        return {"point": round(float(roc_auc_score(y, p_new) - roc_auc_score(y, p_base)), 4)
                if v is dp else round(float(np.mean(v)), 4),
                "ci95": [round(float(np.percentile(v, 2.5)), 4), round(float(np.percentile(v, 97.5)), 4)],
                "frac_gt_0": round(float(np.mean(np.array(v) > 0)), 3)}
    return {"pooled": ci(dp), "macro_mean_of_boot": ci(dm)}


def threshold_rows(tag, p_va, y_va, p_te, y_te):
    """Val-selected thresholds -> test operating points (same method as train_eval)."""
    rows = []
    order = np.argsort(-p_va); yv, pv = y_va[order], p_va[order]
    cum_prec = np.cumsum(yv) / np.arange(1, len(yv) + 1)
    for target in ACCEPT_TARGETS:
        ok = np.where(cum_prec >= target)[0]
        r = {"model": tag, "kind": "auto_accept", "target": target}
        if len(ok):
            thr = float(pv[ok[-1]]); r["threshold"] = round(thr, 4)
            for split, pp, yy in (("val", p_va, y_va), ("test", p_te, y_te)):
                m = pp >= thr
                r[f"{split}_precision"] = round(float(yy[m].mean()), 4) if m.sum() else None
                r[f"{split}_coverage"] = round(float(m.mean()), 4)
                r[f"{split}_recall_of_strong"] = round(float(yy[m].sum() / yy.sum()), 4)
        else:
            r["note"] = "unachievable on val"
        rows.append(r)
    order = np.argsort(p_va); yv, pv = y_va[order], p_va[order]
    cum_npv = np.cumsum(1 - yv) / np.arange(1, len(yv) + 1)
    for target in REJECT_TARGETS:
        ok = np.where(cum_npv >= target)[0]
        r = {"model": tag, "kind": "auto_reject", "target": target}
        if len(ok):
            thr = float(pv[ok[-1]]); r["threshold"] = round(thr, 4)
            for split, pp, yy in (("val", p_va, y_va), ("test", p_te, y_te)):
                m = pp <= thr
                r[f"{split}_npv"] = round(float((1 - yy[m]).mean()), 4) if m.sum() else None
                r[f"{split}_coverage"] = round(float(m.mean()), 4)
                r[f"{split}_specificity_captured"] = round(float((1 - yy)[m].sum() / (1 - yy).sum()), 4)
        else:
            r["note"] = "unachievable on val"
        rows.append(r)
    return rows


def operating_summary(rows, tag):
    """Primary operating pair: accept@0.90 precision target + reject@0.95 NPV target."""
    acc = next(r for r in rows if r["model"] == tag and r["kind"] == "auto_accept" and r["target"] == 0.90)
    rej = next(r for r in rows if r["model"] == tag and r["kind"] == "auto_reject" and r["target"] == 0.95)
    if "note" in acc or "note" in rej:
        return {"note": "target unachievable on val"}
    total = acc["test_coverage"] + rej["test_coverage"]
    return {"accept_thr": acc["threshold"], "reject_thr": rej["threshold"],
            "disjoint": acc["threshold"] > rej["threshold"],
            "test_accept_precision": acc["test_precision"], "test_accept_coverage": acc["test_coverage"],
            "test_reject_npv": rej["test_npv"], "test_reject_coverage": rej["test_coverage"],
            "test_total_auto_triaged": round(total, 4), "test_human_review": round(1 - total, 4)}


def cohens_d(a, b):
    na, nb = len(a), len(b)
    sp = math.sqrt(((na - 1) * a.std(ddof=1) ** 2 + (nb - 1) * b.std(ddof=1) ** 2) / (na + nb - 2))
    return float((a.mean() - b.mean()) / sp) if sp > 0 else float("nan")


def qtiles(v):
    q = np.percentile(v, [25, 50, 75])
    return {"mean": round(float(v.mean()), 2), "sd": round(float(v.std(ddof=1)), 2),
            "q25": round(float(q[0]), 2), "median": round(float(q[1]), 2), "q75": round(float(q[2]), 2)}


# ---------- main ----------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--smoke", action="store_true")
    args = ap.parse_args()
    outdir = os.path.join(BASE, "reports")
    errdir = os.path.join(BASE, "error_analysis")
    if args.smoke:
        outdir = errdir = "/tmp/claude-1000/-home-sasenefrem-Art-Deco/466d65f9-4106-4fd8-b34e-8f73629e7919/scratchpad/smoke"
        os.makedirs(outdir, exist_ok=True)

    Xs, y, src, grp, spl, room, keys = TE.load("siglip2_so400m_naflex")
    if args.smoke:
        rng = np.random.RandomState(0)
        Xm_all = {k: rng.rand(2).astype(np.float32) * 50 for k in keys}
        musiq_missing = []
    else:
        dm = np.load(os.path.join(BASE, "embeddings", "musiq_scores.npz"))
        Xm_all = {str(k): dm["X"][i] for i, k in enumerate(dm["keys"])}
        musiq_missing = [k for k in keys if k not in Xm_all]
    keep = np.array([k in Xm_all for k in keys])
    Xm = np.stack([Xm_all[k] for k, kp in zip(keys, keep) if kp]).astype(np.float32)
    Xs, y, src, grp, spl, room = (a[keep] for a in (Xs, y, src, grp, spl, room))
    keys = [k for k, kp in zip(keys, keep) if kp]
    tr, va, te = spl == "train", spl == "val", spl == "test"
    print(f"rows {len(y)} (missing musiq: {len(musiq_missing)}); "
          f"train/val/test {tr.sum()}/{va.sum()}/{te.sum()}", flush=True)

    OUT = {"musiq_missing": musiq_missing, "n_rows": int(len(y))}

    # --- frozen primary (SigLIP LR) predictions from train_eval run ---
    pred_rows = {r["key"]: r for r in csv.DictReader(
        open(os.path.join(BASE, "reports", "siglip2_predictions.csv")))}
    p_sig = np.full(len(y), np.nan)
    for i, k in enumerate(keys):
        if k in pred_rows:
            p_sig[i] = float(pred_rows[k]["p_lr"])
    assert not np.isnan(p_sig[va | te]).any(), "primary predictions missing for some val/test rows"
    OUT["siglip_lr_primary"] = full_report(y, spl, src, grp, p_sig[va], p_sig[te])
    # sanity: recomputed test pooled AUROC should match reports/siglip2_metrics.json (0.877)
    print("primary test pooled AUROC (recomputed):",
          OUT["siglip_lr_primary"]["test"]["pooled"]["auroc"], flush=True)

    # --- baselines ---
    prev = y[tr].mean()
    OUT["baseline_majority"] = full_report(y, spl, src, grp,
                                           np.full(int(va.sum()), prev), np.full(int(te.sum()), prev))
    srate = {s: float(y[tr & (src == s)].mean()) for s in SOURCES}
    OUT["baseline_source_only"] = full_report(y, spl, src, grp,
                                              np.array([srate[s] for s in src[va]]),
                                              np.array([srate[s] for s in src[te]]))
    OUT["baseline_source_only"]["train_source_rates"] = {k: round(v, 4) for k, v in srate.items()}
    # baseline LOSO (diagnostic): majority -> remaining-3-source prevalence (constant => AUROC 0.5);
    # source-only has no estimate for an unseen source -> same constant. Recorded once.
    OUT["baseline_loso_note"] = ("majority/source-only LOSO predictions are constants for the held-out "
                                 "source => AUROC 0.5 by construction; accuracy = held-out prevalence "
                                 "rounded. Not tabulated further.")

    # --- MUSIQ-only and SigLIP+MUSIQ (val-only selection, test once) ---
    Xc = np.concatenate([Xs, Xm], axis=1)
    fits = {}
    for name, Xf in (("musiq_only", Xm), ("siglip_plus_musiq", Xc)):
        f = select_and_final(Xf, y, spl, name)
        fits[name] = f
        for mn in ("lr", "lgbm"):
            OUT[f"{name}_{mn}"] = full_report(y, spl, src, grp, f[mn]["p_va"], f[mn]["p_te"])
        OUT[f"{name}_selection"] = {"selection_val_auroc": f["selection_val_auroc"],
                                    "selected": f["selected"]}
        loso = loso_eval(Xf, y, src, f["selected"]["lr_C"], f["selected"]["lgbm_params"])
        OUT[f"{name}_loso"] = loso

    # --- paired AUROC difference: primary vs combined (test) ---
    p_comb_lr = fits["siglip_plus_musiq"]["lr"]["p_te"]
    p_comb_gb = fits["siglip_plus_musiq"]["lgbm"]["p_te"]
    OUT["paired_auroc_diff_lr"] = paired_auroc_diff(y[te], p_sig[te], p_comb_lr, src[te], grp[te])
    OUT["paired_auroc_diff_lgbm"] = paired_auroc_diff(y[te], p_sig[te], p_comb_gb, src[te], grp[te])

    # --- absolute metric deltas (combined LR minus primary LR) ---
    def deltas(view):
        a = OUT["siglip_lr_primary"][view]; b = OUT["siglip_plus_musiq_lr"][view]
        return {sc: {k: round(b[sc][k] - a[sc][k], 4) for k in a[sc] if k != "n"}
                for sc in ("pooled", "macro")} | {
                "per_source_auroc": {s: round(b["per_source"][s]["auroc"] - a["per_source"][s]["auroc"], 4)
                                     for s in a["per_source"]}}
    OUT["delta_combined_lr_vs_primary"] = {"val": deltas("val"), "test": deltas("test")}

    # --- operational thresholds (val-selected), primary vs combined ---
    thr_rows = []
    thr_rows += threshold_rows("siglip_lr", p_sig[va], y[va], p_sig[te], y[te])
    thr_rows += threshold_rows("siglip_plus_musiq_lr",
                               fits["siglip_plus_musiq"]["lr"]["p_va"], y[va], p_comb_lr, y[te])
    thr_rows += threshold_rows("siglip_plus_musiq_lgbm",
                               fits["siglip_plus_musiq"]["lgbm"]["p_va"], y[va], p_comb_gb, y[te])
    thr_rows += threshold_rows("musiq_only_lr",
                               fits["musiq_only"]["lr"]["p_va"], y[va],
                               fits["musiq_only"]["lr"]["p_te"], y[te])
    with open(os.path.join(outdir, "ablations_threshold_table.csv"), "w", newline="") as f:
        cols = sorted({k for r in thr_rows for k in r})
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader()
        for r in thr_rows: w.writerow(r)
    OUT["operating_summary"] = {t: operating_summary(thr_rows, t)
                                for t in ("siglip_lr", "siglip_plus_musiq_lr", "siglip_plus_musiq_lgbm")}
    OUT["threshold_table"] = thr_rows

    # --- MUSIQ descriptives ---
    D = {}
    for j, nm in ((0, "koniq"), (1, "ava")):
        v = Xm[:, j]
        D[nm] = {"overall": qtiles(v),
                 "strong": qtiles(v[y == 1]), "weak": qtiles(v[y == 0]),
                 "cohens_d_strong_vs_weak": round(cohens_d(v[y == 1], v[y == 0]), 3),
                 "single_feature_auroc_pooled": round(float(roc_auc_score(y, v)), 4),
                 "by_source": {s: qtiles(v[src == s]) for s in SOURCES},
                 "within_source_cohens_d": {s: round(cohens_d(v[(src == s) & (y == 1)],
                                                              v[(src == s) & (y == 0)]), 3)
                                            for s in SOURCES},
                 "within_source_auroc": {s: round(float(roc_auc_score(y[src == s], v[src == s])), 4)
                                         for s in SOURCES}}
    # correlations with primary prob (val+test rows) and image geometry
    meta = {f"{r['source']}|{r['filename']}": r for r in csv.DictReader(open(TE.MANIFEST))}
    wpx = np.array([float(meta[k]["width"]) for k in keys])
    hpx = np.array([float(meta[k]["height"]) for k in keys])
    geom = {"log_pixels": np.log(wpx * hpx), "width": wpx, "height": hpx,
            "aspect_ratio": np.maximum(wpx, hpx) / np.minimum(wpx, hpx)}
    vt = va | te
    corr = {}
    for j, nm in ((0, "koniq"), (1, "ava")):
        v = Xm[:, j]
        c = {"siglip_prob_pearson": round(float(sps.pearsonr(v[vt], p_sig[vt])[0]), 3),
             "siglip_prob_spearman": round(float(sps.spearmanr(v[vt], p_sig[vt])[0]), 3),
             "label_pointbiserial": round(float(sps.pearsonr(v, y)[0]), 3)}
        for gn, gv in geom.items():
            c[f"{gn}_spearman"] = round(float(sps.spearmanr(v, gv)[0]), 3)
        # source association: eta^2 from one-way ANOVA
        groupsv = [v[src == s] for s in SOURCES]
        ssb = sum(len(g) * (g.mean() - v.mean()) ** 2 for g in groupsv)
        sst = ((v - v.mean()) ** 2).sum()
        c["source_eta_squared"] = round(float(ssb / sst), 3)
        corr[nm] = c
    D["correlations"] = corr
    D["koniq_ava_pearson"] = round(float(sps.pearsonr(Xm[:, 0], Xm[:, 1])[0]), 3)
    # source prediction from MUSIQ alone
    probe = Pipeline([("sc", StandardScaler()),
                      ("lr", LogisticRegression(C=1.0, max_iter=3000, random_state=SEED))])
    probe.fit(Xm[tr], src[tr])
    D["source_probe_musiq_only"] = {
        "val_acc": round(float(probe.score(Xm[va], src[va])), 4),
        "test_acc": round(float(probe.score(Xm[te], src[te])), 4),
        "majority_source_baseline": round(float(Counter(src[tr]).most_common(1)[0][1] / tr.sum()), 4)}
    OUT["musiq_descriptives"] = D

    # --- error overlap on TEST at threshold 0.5 (error_analysis.py convention) ---
    yh_sig = (p_sig[te] >= 0.5).astype(int)
    yh_cmb = (p_comb_lr >= 0.5).astype(int)
    yt = y[te]; kt = [k for k, m in zip(keys, te) if m]
    idx = np.arange(len(yt))
    cat = {
        "fp_corrected": idx[(yt == 0) & (yh_sig == 1) & (yh_cmb == 0)],
        "fn_corrected": idx[(yt == 1) & (yh_sig == 0) & (yh_cmb == 1)],
        "new_fp": idx[(yt == 0) & (yh_sig == 0) & (yh_cmb == 1)],
        "new_fn": idx[(yt == 1) & (yh_sig == 1) & (yh_cmb == 0)],
    }
    te_glob = np.where(te)[0]
    ov = {"threshold": 0.5,
          "primary_test_errors": int((yh_sig != yt).sum()),
          "combined_test_errors": int((yh_cmb != yt).sum())}
    rows_ov = []
    for cname, ii in cat.items():
        ov[cname] = int(len(ii))
        for i in ii:
            g = te_glob[i]
            m = meta[kt[i]]
            w_, h_ = int(m["width"]), int(m["height"])
            rows_ov.append({
                "category": cname, "key": kt[i], "source": src[g], "room": room[g],
                "y_true": "strong" if yt[i] else "weak",
                "p_siglip": round(float(p_sig[g]), 4), "p_combined": round(float(p_comb_lr[i]), 4),
                "musiq_koniq": round(float(Xm[g, 0]), 2), "musiq_ava": round(float(Xm[g, 1]), 2),
                "width": w_, "height": h_, "low_res": min(w_, h_) < 640,
                "extreme_aspect": (max(w_, h_) / max(1, min(w_, h_))) > 2.2,
                "image_path": m["image_path"],
            })
    OUT["error_overlap"] = ov
    with open(os.path.join(errdir, "musiq_overlap.csv"), "w", newline="") as f:
        if rows_ov:
            w = csv.DictWriter(f, fieldnames=list(rows_ov[0].keys())); w.writeheader()
            for r in rows_ov: w.writerow(r)

    # contact sheets: corrected (fp+fn) and new errors, sorted by |delta p|, max 20 each
    from PIL import Image, ImageDraw, ImageFont
    Image.MAX_IMAGE_PIXELS = None
    def sheet(items, fname, color):
        if not items:
            return
        items = sorted(items, key=lambda r: -abs(r["p_combined"] - r["p_siglip"]))[:20]
        COLS, CW, CH, PAD = 5, 320, 380, 6
        nrows = math.ceil(len(items) / COLS)
        try: font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 17)
        except Exception: font = ImageFont.load_default()
        sh = Image.new("RGB", (COLS * (CW + PAD) + PAD, nrows * (CH + PAD) + PAD), (18, 18, 18))
        dr = ImageDraw.Draw(sh)
        for j, e in enumerate(items):
            try: im = Image.open(e["image_path"]).convert("RGB")
            except Exception: continue
            im.thumbnail((CW, CH - 44))
            cx = PAD + (j % COLS) * (CW + PAD); cy = PAD + (j // COLS) * (CH + PAD)
            sh.paste(im, (cx + (CW - im.width) // 2, cy + 44 + (CH - 44 - im.height) // 2))
            dr.rectangle([cx, cy, cx + CW, cy + 42], fill=(0, 0, 0))
            dr.text((cx + 4, cy + 2), f"{e['category']} {e['key'].split('|')[1][:20]}", fill=color, font=font)
            dr.text((cx + 4, cy + 22),
                    f"y={e['y_true']} sig={e['p_siglip']:.2f} cmb={e['p_combined']:.2f} k={e['musiq_koniq']:.0f}",
                    fill=(220, 220, 220), font=font)
        sh.save(os.path.join(errdir, fname), "JPEG", quality=85)
    sheet([r for r in rows_ov if r["category"] in ("fp_corrected", "fn_corrected")],
          "musiq_overlap_corrected.jpg", (120, 255, 140))
    sheet([r for r in rows_ov if r["category"] in ("new_fp", "new_fn")],
          "musiq_overlap_new_errors.jpg", (255, 120, 120))

    json.dump(OUT, open(os.path.join(outdir, "ablations_full.json"), "w"), indent=2)
    print(json.dumps({
        "test_pooled_auroc": {m: OUT[m]["test"]["pooled"]["auroc"] for m in
                              ("baseline_majority", "baseline_source_only", "musiq_only_lr",
                               "musiq_only_lgbm", "siglip_lr_primary", "siglip_plus_musiq_lr",
                               "siglip_plus_musiq_lgbm")},
        "paired_auroc_diff_lr": OUT["paired_auroc_diff_lr"],
        "operating_summary": OUT["operating_summary"],
        "error_overlap": OUT["error_overlap"],
    }, indent=2))


if __name__ == "__main__":
    main()
