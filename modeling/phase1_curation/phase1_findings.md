# Phase 1 findings: auto-curation classifier + MUSIQ ablation

> **STATUS: FROZEN (2026-08-16). This is the final Phase 1 model and operating point.**
> `curator_v1` = SigLIP2 So400m NaFlex embeddings + L2 logistic regression, C=0.003
> (`models/siglip2_lr.joblib`). Auto-accept p >= 0.749, auto-reject p <= 0.107,
> human review 0.107 < p < 0.749. Validated: 36.7% auto-accept, 14.6% auto-reject,
> 51.3% total automatically triaged, 48.7% human review. MUSIQ is NOT included; that
> ablation is closed. Do not retune or add features without a new validation result
> that specifically reopens this.

Date: 2026-08-16. Cohort: dataset/v2 manifest, `eligible_curation_classifier == True`,
3,606 images (1,968 strong / 1,638 weak), frozen 70/15/15 splits by `split_group_id`
(train 2,525 / val 541 / test 540). All selection on train/val only; test evaluated once
per final model. CIs are 95% group bootstrap over `split_group_id` (1,000 reps).

## Primary result (frozen): SigLIP 2 logistic regression

Selected on validation: L2 LR, C=0.003, on frozen SigLIP 2 So400m NaFlex embeddings
(1,152-d), refit on train+val, test evaluated once.

- Test pooled: accuracy 0.798, balanced accuracy 0.797, AUROC 0.877 [0.844, 0.908],
  AP 0.893, F1 0.815, Brier 0.142, ECE 0.023.
- Test macro across sources: AUROC 0.874 [0.837, 0.905]. Per-source AUROC:
  ad 0.853, scrape 0.893, tdf 0.855, woi 0.894.
- LOSO macro AUROC 0.847 (folds 0.832 to 0.881): transfers to unseen sources.
- Beats the source-only baseline (0.607 pooled accuracy, AUROC 0.615; macro AUROC 0.500)
  pooled, macro, per-source, and in LOSO, per the prespecified decision rule.

### Operational triage (thresholds selected on validation, reported on test)

- Auto-accept (90% precision target): 91.4% test precision at 36.7% coverage.
- Auto-reject (95% NPV target): 96.2% test NPV at 14.6% coverage.
- **Total automatically triaged: 51.3% of incoming images. Human review: 48.7%.**
  (This corrects earlier wording that overstated the automatic share.)

## MUSIQ ablation (prespecified)

Question: is the strong/weak label just generic photographic or aesthetic quality, and
does MUSIQ add anything beyond SigLIP? Features: musiq-koniq (technical IQA) +
musiq-ava (aesthetic) as one 2-feature set, as prespecified in `ablations.py`. Neither
score alone was prespecified as primary; single-score numbers below are descriptive.
Hyperparameters for the new feature sets were selected on validation over the same
grids as the primary protocol. HPSv3 remains hardware-deferred (7B VLM, needs ~15 GB;
box has 11 GB and no GPU); not silently skipped.

### Model comparison (test, pooled)

| Model | Acc | BalAcc | AUROC | AP | F1 | Brier | ECE | Macro AUROC | LOSO macro |
|---|---|---|---|---|---|---|---|---|---|
| Majority | 0.546 | 0.500 | 0.500 | 0.546 | 0.707 | 0.248 | 0.001 | 0.500 | n/a (constant) |
| Source-only | 0.607 | 0.594 | 0.615 | 0.619 | 0.673 | 0.237 | 0.001 | 0.500 | 0.5 by construction |
| MUSIQ-only LR | 0.561 | 0.531 | 0.580 [0.531, 0.625] | 0.635 | 0.680 | 0.243 | 0.010 | 0.545 [0.487, 0.602] | 0.539 |
| MUSIQ-only LGBM | 0.535 | 0.517 | 0.564 | 0.628 | 0.626 | 0.247 | 0.065 | 0.531 | 0.503 |
| **SigLIP LR (primary)** | 0.798 | 0.797 | **0.877** [0.844, 0.908] | 0.893 | 0.815 | 0.142 | 0.023 | 0.874 | 0.847 |
| SigLIP+MUSIQ LR | 0.800 | 0.798 | 0.877 [0.844, 0.908] | 0.893 | 0.817 | 0.142 | 0.029 | 0.873 | 0.848 |
| SigLIP+MUSIQ LGBM | 0.782 | 0.780 | 0.857 | 0.873 | 0.800 | 0.155 | 0.054 | 0.851 | 0.823 |

### Q1. Can MUSIQ explain the label from generic quality alone? No.

MUSIQ-only test AUROC is 0.580 pooled, BELOW the source-only baseline (0.615), and
macro 0.545. Within sources it is near chance: per-source AUROC ad 0.564,
scrape 0.642, tdf 0.488, woi 0.487. Only scrape shows modest signal (its weak bucket
contains screenshots, collages, and moodboards that depress aesthetic scores; within-
scrape ava effect size d=0.54 vs d≤0.13 elsewhere). Pooled effect sizes are small:
koniq d=0.16 (strong 69.4 ± 6.8 vs weak 68.3 ± 7.7), ava d=0.29 (5.16 ± 0.36 vs
5.07 ± 0.33). The curation labels do NOT substantially reflect generic photographic
or aesthetic quality.

### Q2. Does MUSIQ add information beyond SigLIP? No.

SigLIP+MUSIQ LR vs SigLIP LR (test): ΔAUROC pooled +0.0001, paired group-bootstrap CI
[-0.0012, +0.0015]; macro ΔAUROC -0.0011 [-0.0045, +0.0011]. Δaccuracy +0.0019,
Δbalanced-accuracy +0.0017, ΔAP -0.0002, ΔF1 +0.0020, ΔBrier -0.0001 (flat),
ΔECE +0.0051 (calibration slightly WORSE). Per-source ΔAUROC: ad -0.0004,
scrape -0.0002, tdf +0.0005, woi -0.0041; the smallest source (woi) is the one that
degrades. LOSO macro moves 0.8474 to 0.8483 (+0.0009, all four folds within +0.002,
an order of magnitude inside CI noise). Adding MUSIQ to LightGBM is actively harmful:
paired ΔAUROC -0.020 [-0.038, -0.005]. Under the prespecified rule (meaningful only if
consistent across sources or LOSO folds AND improving calibration or useful
precision-at-coverage), this fails on every count.

### Q3. Is the MUSIQ signal transferable across sources? No.

MUSIQ-only LOSO macro AUROC: 0.539 (LR), 0.503 (LGBM); chance on every held-out source
except a residual 0.61 on scrape. What MUSIQ actually measures here:

- Resolution, strongly: koniq vs log(pixels) Spearman -0.50 (height -0.54, width -0.19),
  ava -0.36. Higher-resolution images score LOWER (the full-res branch exposes noise
  and compression detail). This is a technical artifact axis, not room quality.
- Source, weakly: source eta² 0.08 (koniq) / 0.03 (ava); MUSIQ-only source probe 40.7%
  test accuracy vs 37.2% majority baseline. By-source koniq means: tdf 71.7, ad 68.7,
  scrape 68.5, woi 64.2.
- SigLIP probability, weakly: Pearson r = 0.12 (koniq), 0.20 (ava). MUSIQ is not even
  strongly correlated with the primary model; it is simply uninformative for this label.
- Aspect ratio: koniq +0.15, ava +0.04 (negligible).

Conclusion: MUSIQ detects photographic-pipeline properties (resolution, compression,
screenshot/collage artifacts in scrape), not Ajiwai room quality or composition.

### Q4. Does MUSIQ improve auto-triage at the required precision levels? No.

Validation-selected thresholds, test operating points:

| Operating point | SigLIP LR (primary) | SigLIP+MUSIQ LR |
|---|---|---|
| Auto-accept @90% precision target | 91.4% precision, 36.7% coverage | 91.5% precision, 37.0% coverage |
| Auto-accept @95% precision target | 94.7% precision, 17.6% coverage | 93.2% precision, 16.3% coverage |
| Auto-reject @90% NPV target | 91.8% NPV, 20.4% coverage | 92.6% NPV, 20.2% coverage |
| Auto-reject @95% NPV target | 96.2% NPV, 14.6% coverage | 95.0% NPV, 14.8% coverage |
| Total auto-triaged (accept@90 + reject@95) | 51.3% | 51.9% |
| Human review | 48.7% | 48.1% |

The +0.6pp triage difference is threshold jitter, and the combined model's achieved
NPV at the 95% target drops from 96.2% to 95.0%. No real coverage gain at either
precision level. (Full grid incl. 80/85% targets: reports/ablations_threshold_table.csv.)

### Error overlap (test, threshold 0.5)

109 primary errors vs 108 combined. Changes: 2 false negatives corrected, 1 new false
negative, 0 false-positive changes. All three moved |Δp| ≤ 0.03 around the 0.5 line
(coin flips, not corrections). Inspected contact sheets
(error_analysis/musiq_overlap_*.jpg): the images are clean, well-lit rooms with
prominent art; none involve blur, exposure problems, screenshots, crops, small art,
non-painting media, or secondary home photographs. There is no systematic error class
that MUSIQ fixes.

## Extraction sensitivity (diagnostics only; no selection or tuning used these)

Extraction deviations from the pyiqa default, both disclosed: bf16 autocast on CPU,
and a >4 MP aspect-preserving downscale guard (the unbounded full-resolution branch
needs ~46 GB of attention for the 35 MP outlier and OOM-killed the first run).

1. Downscale guard: 47/3,606 images (1.3%), ALL in scrape (4.6% of scrape; 0% of
   ad/tdf/woi). By label: 1.42% of strong, 1.16% of weak. By split: train 1.39%,
   val 1.29%, test 0.93%.
2. bf16 vs fp32 (64-image stratified sample covering all sources, both labels,
   small/large images, high/low primary-model probability; same 4 MP guard):
   koniq mean |Δ| 0.12, median 0.10, max 0.38 (on a ~60-point observed range),
   Pearson 0.9997, Spearman 0.9990; ava mean |Δ| 0.008, max 0.025, Pearson 0.9996.
   bf16 reproducibility (8 rescored images): exact, |Δ| = 0.
3. Cap sensitivity: for 16 native-safe 4-8 MP images, native vs 4 MP koniq mean
   |Δ| 4.7 (max 15.5), Pearson 0.92; ava mean |Δ| 0.08, Pearson 0.98. For all 22
   images >8 MP (native infeasible on this box), 2 MP vs 4 MP koniq mean |Δ| 8.2,
   Pearson 0.95. Downscaling systematically RAISES koniq, consistent with the strong
   negative resolution correlation above; the cap therefore mildly reduces a
   resolution artifact for the 47 affected images.
4. KONIQ and AVA are reported separately throughout; the prespecified confirmatory
   representation is the joint 2-feature set, and the frozen primary comparison is
   the SigLIP LR regardless of either variant's individual test result.
5. Could bf16 or the cap change the verdict? Implausible. bf16 error is ~2% of one
   within-class SD with rank correlation >0.999. The cap touches 1.3% of images, all
   in scrape, yet the sources with ZERO capped images (ad, tdf, woi) are exactly where
   MUSIQ shows no within-source signal (AUROC 0.49 to 0.56), so the absence of signal
   cannot be an extraction artifact. Closing the 0.877 vs 0.580 gap is far beyond any
   score perturbation these deviations can produce.

## MUSIQ provenance

- Implementation: pyiqa 0.1.16 (PyPI release of chaofengc/IQA-PyTorch), torch 2.13.0,
  CPU. **This is the community PyTorch port of MUSIQ, not the official Google TF/JAX
  implementation.** Scores are the port's reproduction of the official checkpoints.
- Models: pyiqa `musiq` (pretrained=koniq10k, checkpoint musiq_koniq_ckpt-e95806b9.pth)
  and `musiq-ava` (pretrained=ava, checkpoint musiq_ava_ckpt-e8d3f067.pth), downloaded
  from huggingface.co/chaofengc/IQA-PyTorch-Weights. Full SHA-256 hashes in
  embeddings/musiq_scores.provenance.json.
- Preprocessing: multi-scale ARP (longer side 224 and 384) plus full-resolution patch
  branch, 32px patches, inputs [0,1] RGB normalized to [-1,1] internally; images >4 MP
  downscaled to 4 MP (LANCZOS) before scoring (47 images); bf16 autocast.
- Scoring direction: higher = better for both. Observed ranges: koniq 19.4 to 79.0
  (nominal ~0-100), ava 3.56 to 6.47 (nominal 1-10). Failures: 0 of 3,606. No NaN/inf.

## Verdict: C

**MUSIQ is mostly redundant with SigLIP and does not justify added production
complexity.** Stronger than that: MUSIQ carries almost no label-relevant signal at all
(0.580 pooled AUROC, below the 0.615 source-only baseline; near chance within sources
and in LOSO), the paired AUROC difference is +0.0001 with CI [-0.0012, +0.0015],
calibration worsens slightly, the smallest source degrades, and operational coverage
at the required precision levels does not improve (achieved NPV at the 95% target
drops). Verdict A is firmly excluded: the curation labels are not explained by generic
photographic or aesthetic quality. Elements of D exist (the little signal MUSIQ has is
scrape-specific and resolution-driven, and adding it to LightGBM is significantly
harmful), but the combined LR is not harmed, so C is the accurate summary.

## Recommendation for production curator_v1

Ship the SigLIP 2 So400m NaFlex embedding + logistic regression (C=0.003) alone
(models/siglip2_lr.joblib). Do not add MUSIQ: one extra model dependency, ~12 s/image
CPU inference (vs ~1 s for SigLIP embedding), OOM hazards on large scrapes, and zero
measured benefit. Operate at the validation-selected thresholds: auto-accept at
p ≥ 0.749 (91.4% test precision, 36.7% coverage), auto-reject at p ≤ 0.107 (96.2%
test NPV, 14.6% coverage), totaling 51.3% automatic triage with 48.7% of images going
to human review. Revisit quality features only if a GPU becomes available for the
deferred HPSv3 ablation, or if scrape-style screenshot/collage inputs grow enough that
a cheap dedicated artifact detector (not MUSIQ) is worth prespecifying.
