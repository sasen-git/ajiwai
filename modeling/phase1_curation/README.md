# Phase 1 — auto-curation classifier (strong vs weak)

> **STATUS: FROZEN (2026-08-16).** Production `curator_v1` = SigLIP2 embeddings +
> L2 LR (C=0.003), auto-accept p >= 0.749 / auto-reject p <= 0.107 / human review
> between. Validated operating point: 36.7% + 14.6% = 51.3% auto-triaged, 48.7%
> human review. MUSIQ excluded (ablation closed; see phase1_findings.md). No further
> tuning or feature additions unless a future validation result reopens this.

Predicts Ajiwai's harsh curation outcome from image content alone, so future scrapes can
be auto-triaged (auto-accept / human review / auto-reject).

**Inputs policy:** primary models see ONLY frozen image embeddings. `source`, filenames,
paths, URLs, likes, titles, captions, tags, IDs, duplicate fields, and split fields are
never model inputs. Source is used only for diagnostics, stratification, weighting
experiments, and evaluation. No backbone fine-tuning.

**Cohort:** `dataset/v2/manifest.csv` (frozen, read-only), rows with
`eligible_curation_classifier == True` — 3,606 images (strong 1,968 / weak 1,638;
people operationally excluded). Splits used as-is: train 2,525 / val 541 / test 540.
Test sealed until model + hyperparameters selected on train/val; selected models refit
on train+val and evaluated once on test.

## Hardware context (affects ablations)
CPU-only WSL2 box, 16 cores, 11 GB RAM. SigLIP 2 runs in bf16 on CPU.
**HPSv3 (7B VLM, ~15 GB) is hardware-deferred** — documented, not silently skipped.
MUSIQ runs via the `pyiqa` PyTorch port of the official checkpoints (official TF/JAX
stack not installed); disclosed in provenance.

## Exact commands (run from this directory)
```bash
# 1. Extract frozen SigLIP 2 embeddings (google/siglip2-so400m-patch16-naflex, dim 1152)
python3 extract_embeddings.py                      # ~50 min CPU; writes embeddings/*.npz + provenance

# 2. Train + evaluate (baselines, LR, LightGBM, weighting variants, LOSO, source probe,
#    bootstrap CIs by split_group_id, threshold table, predictions for error analysis)
python3 train_eval.py                              # writes models/*.joblib, reports/siglip2_*

# 3. MUSIQ extraction (resumable, 4 workers, bf16, >4MP guard; ~4.5 h CPU)
#    Supersedes the extraction half of ablations.py (which saved nothing on crash
#    and OOM'd on a 35 MP image). Restart-safe: reruns skip checkpointed images.
python3 extract_musiq_parallel.py                  # writes embeddings/musiq_scores.npz + provenance

# 3b. Extraction sensitivity diagnostics (bf16-vs-fp32, 4MP-cap effects; ~25 min)
python3 extraction_sensitivity.py                  # writes reports/extraction_sensitivity.json

# 3c. Full MUSIQ ablation (baselines, MUSIQ-only, SigLIP+MUSIQ, paired bootstrap,
#     LOSO, thresholds, descriptives, error overlap; ~35 min)
python3 ablations_full.py                          # writes reports/ablations_full.json + threshold CSV
                                                   # + error_analysis/musiq_overlap_*
# (ablations.py kept for the prespecified-protocol record; superseded by the above)

# 4. Error analysis (top-50 FP/FN tables + contact sheets, breakdowns)
python3 error_analysis.py                          # writes error_analysis/*
```

## Outputs
- `embeddings/` — cached embeddings + `.provenance.json` (model id, HF revision, dtype,
  preprocessing config, package versions, image failures, deterministic row order)
- `models/` — serialized selected models (`joblib`)
- `reports/siglip2_metrics.json` — all metrics: pooled / macro / per-source, val + sealed
  test, 95% bootstrap CIs (resampling `split_group_id`, 1000 reps), selection trace,
  weighting-experiment results, source probe
- `reports/siglip2_loso_metrics.json` — 4 leave-one-source-out folds
- `reports/siglip2_threshold_table.csv` — auto-accept precision targets (80/85/90/95%) and
  auto-reject NPV targets, thresholds chosen on VAL, reported on val + test, with coverage
- `reports/siglip2_predictions.csv` — per-image predictions (val+test) for review
- `reports/ablations.json` — quality-vs-curation ablations
- `error_analysis/` — FP/FN CSVs + contact sheets + `error_breakdown.json` +
  `suspected_label_issues.csv` (manual; NO relabeling in this phase)
- `phase1_findings.md` — the honest conclusion (see decision rule below)

## Decision rule (per spec)
The model is NOT declared successful merely for beating the 0.61 source-only baseline
pooled. The conclusion depends on: macro per-source results, LOSO transfer, calibration,
and achievable precision at useful automation coverage.
