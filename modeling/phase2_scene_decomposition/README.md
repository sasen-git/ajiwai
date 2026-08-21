# Phase 2 prep — scene decomposition (artwork detection + room decontamination)

Goal: a room-context representation that does not directly contain the existing wall
art, so Phase 2 compatibility learning cannot cheat by reading the designer's already-
chosen artwork. Pipeline under construction:

room image -> detect wall art -> mask -> art-suppressed image/representation ->
leakage validation -> Phase 2 inputs.

Originals are NEVER overwritten; masked outputs and masks live under `images/`
(art_masked/, masks/) with a manifest mapping originals to outputs.

## Stage 1 audit (DONE 2026-08-16) — 400-image stratified sample, seed 42

60 strong + 40 weak per source; presence/count annotated visually (contact sheets,
4 parallel vision annotators + calibration sheet + full-res re-check of 9 uncertain).
`benchmark/audit_merged.csv`.

- Art present: strong 97.1% (233/240; per source 95-98%), weak 73.8% (118/160).
- Artworks per strong image: one 45%, two-three 35%, four-six 10%, seven+ 7%.
- Failure-case prevalence (all 400): tiny/distant art 14%, gallery walls 9%,
  edge-truncated art 5%, prominent mirrors 4%, murals/scenic wallpaper 3-4%,
  leaning art 3%, non-room images 3%, screenshot UI overlays 2%, prominent TVs <1%.
- Implication: masking must handle multi-instance rooms (55% of strong have 2+) and
  gallery walls; mirrors/TVs are the main confusion risks worth monitoring.

## Stage 2 benchmark (IN PROGRESS)

- `benchmark/sample_manifest.csv` + `audit_merged.csv` = image-level gold (400).
- Box-level gold: 152-image subset (24 strong + 14 weak per source), verified from
  NMS-deduplicated low-threshold detector proposals via numbered overlays
  (`verify_overlays.py`). Used for detector-to-detector IoU, precision, threshold
  comparison, and error analysis ONLY.
- INDEPENDENT absolute-recall gold (added per Sasen 2026-08-16, fixes the shared-miss
  blind spot of proposal-derived gold): 100 of the 152 (16 strong + 9 weak per source,
  seed 43, `blind_subset.csv`). Annotators exhaustively enumerate every visible
  artwork instance from the ORIGINAL full-resolution image WITHOUT seeing any detector
  proposals (location + size class + kind + truncated/occluded/distant flags; gallery
  clusters with count estimates). Detector coverage of each enumerated instance is
  judged afterward against the final thresholded+dilated masks. This subset yields:
  true instance-level recall; image-level "any art left unmasked" rate (THE headline
  metric: fraction of art-containing rooms with at least one artwork still visible
  after masking); recall for tiny/distant art; recall for gallery walls /
  multi-instance scenes; shared misses across both detectors. These absolute-recall
  numbers are reported separately from the proposal-derived metrics.
- Detectors under evaluation (both Apache 2.0, local CPU):
  - `gdino_tiny` Grounding DINO 1.0 (IDEA-Research/grounding-dino-tiny), 2-prompt
    ensemble, ~15 s/img for both prompts. Grounding DINO 1.5 is API-only -> not a
    dependency, per plan.
  - `owlv2_base` google/owlv2-base-patch16-ensemble, 9 phrase queries.
  - Raw proposals at threshold 0.15/0.10 in `benchmark/proposals_*.json`; operating
    thresholds chosen AFTER verification via precision/recall sweep, optimizing recall
    (leaving art visible is worse than over-masking wall).

## Stage 3 masking strategy (DONE 2026-08-17)

Image-space masking (rectangles, neutral fill, blur, OpenCV inpaint) all rejected:
artificial blocks, preserved artwork information, hallucinated wall structure, poor on
patterned walls. Settled on representation-level suppression: SAM masks the detected
artwork, and the SigLIP2 NaFlex patches it covers are switched off in
`pixel_attention_mask`. Disabled patches provably cannot influence the embedding
(cosine 1.000000 under adversarial patch contents, re-verified on the pooled head).

## Stage 4 leakage validation (DONE 2026-08-17) — VERDICT: GO WITH EXCLUSIONS

Full writeup in `scene_decomposition_findings.md`; metrics in
`reports/final_room_context_v1.json`; visual check in
`contact_sheets/leakage_room_context_v1_4.jpg`.

Policy frozen as `room_context_v1`. On the 100-image blind gold set, after exclusions:
94.6% artwork-instance coverage, 8.3% of art rooms still showing any artwork
(6.9% strong), **0 leaks out of 72 ordinary unflagged framed/photo/poster artworks**,
median 15.3% of patches disabled. 8% of art rooms are excluded rather than masked.

The original phrase filter was the leak source, not SAM or the patch rule: Grounding
DINO merges query phrases, so vetoing any phrase containing "wall art" discarded tight,
confident artwork boxes. Broad phrases are now gated by confidence and size instead.

## Stage 4b functional leakage probe (DONE 2026-08-18) — PASSED

Can a suppressed room embedding still recover WHICH artwork it had? Suppression pushes
the true artwork down a median 6 rank positions (worse in 81% of rooms) while leaving a
non-art control crop unmoved (Wilcoxon p=2.2e-12), so it removes artwork information
specifically. Room-to-room similarity structure survives (Spearman 0.911, 74% top-10
neighbour overlap). `benchmark/leakage_probe*.py`, `reports/functional_leakage_*.json`.

**Blocking issue for Phase 2, not for this pipeline:** a crop containing NO artwork,
taken from the same photo, retrieves its own room at 53.6% top-1, about 6x the residual
artwork signal. Same-photograph style is the dominant shortcut. Phase 2 artwork images
must not be crops of the room photos they are paired with.

## Stage 5 (NEXT, not started)

Run Grounding DINO + OWLv2 over the remaining cohort to extend the proposal cache,
then `python3 room_context_v1.py <manifest.csv> <out_dir>` across all 3,606 images.
Deterministic and resumable. Drop images whose records carry `exclusion_flags`.
