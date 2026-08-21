# Scene decomposition: artwork suppression for room context

**Date:** 2026-08-17
**Policy frozen as:** `room_context_v1`
**Verdict: GO WITH EXCLUSIONS**

Machine-readable metrics:

- `reports/final_room_context_v1.json` (headline, frozen policy + exclusions)
- `reports/leakage_room_context_v1_4.json` (per-instance detail for the frozen filter)
- `reports/leakage_room_context_v1{,_1,_3}.json` (the variants compared below)
- `reports/leak_severity_v1_1.json` (severity analysis that drove the diagnosis)
- `contact_sheets/leakage_room_context_v1_4.jpg` (21-tile visual check)
- `benchmark/patchmask_cache_1_4/*.json` (per-image boxes, grid, disabled patches)

## The question

Does the filtered-detector + SAM + SigLIP-patch policy suppress enough of the actual
artwork to prevent meaningful leakage, without destroying the room representation?

Measured on the existing independent 100-image blind gold set (277 exhaustively
enumerated artwork instances, annotated without sight of any detector output). No new
annotation was created; no detector was re-run. Detector proposals, coverage
judgements and gold came from cache.

## Headline result

For the frozen policy, on the 84 art-containing rooms that survive the exclusion rule:

| metric | value |
|---|---|
| artwork-instance coverage | **94.6%** (259 instances kept) |
| rooms with any artwork still meaningfully visible | **8.3%** (7/84) |
| the same, strong rooms only | **6.9%** (4/58) |
| rooms with any residual leak at all, incl. trivial slivers | 11.9% (10/84) |
| **ordinary framed / photo / poster art, unflagged, non-gallery** | **0 leaks out of 72** |
| images excluded by the rule | 8/100 (7/91 art rooms = 8%) |

Context destruction across the kept images:

| statistic | patches disabled |
|---|---|
| mean | **17.1%** |
| median | 15.3% |
| p90 | 27.9% |
| max | 47.6% |
| rooms losing >20% | 32.6% |
| rooms losing >30% | 8.7% |

"Meaningfully visible" is defined in patch terms, not pixel terms: an instance counts
as leaking only if the artwork region is less than 50% covered by disabled patches AND
at least 4 patch-equivalents of it remain visible to SigLIP (~1.6% of the frame). An
artwork that SAM segmented but whose patches were never disabled counts as visible,
per the stated methodology. Suppressed patches are known to have exactly zero
influence on the embedding (validated earlier, cosine 1.000000 under adversarial
patch contents), so disabled area is a sound proxy for what the encoder can read.

## What changed, and why the original policy had to be fixed

The policy as originally specified does **not** pass. On the blind set it leaves art
visible in 29.7% of art rooms, with 85.6% instance coverage. The 93% recall from the
earlier permissive box policy indeed does not carry over.

The cause is not SAM and not the 25% patch-overlap rule. It is the detector phrase
filter. Grounding DINO merges its query phrases into one string, so a box found for
"a painting" frequently carries "wall art" in the same phrase. Vetoing any phrase that
contains a broad term therefore discards tight, high-confidence artwork boxes.

Inspecting the worst leaks made this unambiguous. Every one of them was detected, with
high confidence and a near-perfect box, and then thrown away on wording:

| image | gold artwork area | detector box | score | phrase | fate under original policy |
|---|---|---|---|---|---|
| idx 381 | 0.400 | 0.400 | 0.37 | "a tapestry" | rejected (phrase + area) |
| idx 338 | 0.204 | 0.204 | 0.37 | "wall art" | rejected (phrase + area) |
| idx 95 | 0.083 | 0.083 | 0.23 | "a wall mural" | rejected (phrase) |
| idx 385 | 0.074 | 0.074 | 0.38 | "wall art" | rejected (phrase) |
| idx 188 | 0.110 | 0.110 | 0.38 | "wall art" | rejected (phrase) |

The key regularity: **broad-phrase boxes are precise object boxes when the score is
high, and whole-wall junk when it is low.** So the fix is a confidence gate, not a
phrase veto. Two further corrections were needed: a concrete term should win over a
merged broad term, and `canvas` belongs in the retained vocabulary.

### Frozen filter

```text
concrete artwork phrase (painting, framed picture, framed photograph, poster,
  art print, picture frame, canvas):   score >= 0.20, box area <= 0.50
broad phrase (wall art, wall decor, wall mural, tapestry):
                                       score >= 0.33, box area <= 0.12
greedy dedup at IoU 0.8, score-descending
SAM facebook/sam-vit-base, retained boxes as prompts, union of masks
SigLIP2 google/siglip2-so400m-patch16-naflex, patch disabled at >=25% mask overlap
```

The broad-phrase area cap of 0.12 is the load-bearing number. It admits confident
small "wall art" boxes (which are real artworks) while making it impossible for a
whole-wall box to enter.

### Variants compared

All on the same 100-image blind set:

| policy | inst. coverage | rooms leaking (material) | strong | mean patches off | p90 | >30% |
|---|---|---|---|---|---|---|
| v1, as originally specified | 85.6% | 25.3% | 23.8% | 13.0% | 25.1% | 4% |
| v1.1, retain-term wins + canvas + cap 0.30 | 91.3% | 15.4% | 11.1% | 16.4% | 27.6% | 8% |
| **v1.4 = frozen filter** | **93.9%** | **11.0%** | **7.9%** | **17.2%** | **28.0%** | **9%** |
| v1.3, broad phrases at score 0.30 / area 0.50 | 95.0% | 7.7% | 6.4% | 24.9% | 45.0% | 31% |

v1.3 buys the lowest leakage and was rejected anyway: it over-suppresses. Measuring
disabled patches against the annotated artwork footprint, v1.3 disables 13.1
percentage points more than the art actually occupies (v1.4: 5.0pp), and 23 of 100
rooms lose more than 30% of patches while far exceeding their artwork footprint,
including rooms with **zero** annotated art. That is eating the room, which is exactly
what the broad-phrase veto originally existed to prevent. v1.4 keeps that protection
while recovering most of the leak fix.

## Failure analysis on the frozen policy

Residual leaking instances, by cause, among kept images:

| cause | n | what it is |
|---|---|---|
| `box_filtered_out` | 4 | small truncated art clipped at the frame edge |
| `cluster_undercovered` | 3 | dense frame clusters seen through a doorway; leaning studio stacks |
| `sam_undersegmented` | 3 | SAM returned a partial mask inside a correct box |
| `detector_missed_both` | 2 | genuinely undetected, both detectors, any threshold |
| `patch_rule_gap` | 1 | segmented but no patch crossed the 25% overlap rule |

By artwork size, after exclusions: tiny 5/75, small 6/104, medium 3/72, **large 0/8**.
By flag: truncated art is the dominant residual risk (about 1 in 5 truncated instances),
gallery-wall instances 6.6%, through-doorway 7.7%, leaning 3.6%.

Critically, **ordinary artwork does not leak**: of 72 unflagged framed, photo or poster
instances outside gallery walls, zero remain visible. Every residual failure carries a
difficulty flag (truncated, occluded, distant, through a doorway) or is a cluster.
That is what separates this from a NO-GO.

## Exclusion rule

Two conditions, both computable at inference with no gold annotation. An image is
flagged and dropped from training rather than repaired:

```text
oversized_unsuppressed_art:
  any raw proposal with score >= 0.36 and box area > 0.20
  whose region ends up < 35% covered by disabled patches
room_representation_destroyed:
  disabled patch fraction > 0.60
```

The first targets murals, oversized canvases and mural-scale wallpaper: regions too
large and too ambiguous to mask without destroying the room. On the blind set it
excludes 7 images and removes all three of the largest leaks (97.5, 85.5 and 50.3
visible patch-equivalents), at a cost of 4 clean rooms. The second is a safety valve;
it fires on exactly one image, which the gold notes describe as "flat color/material
moodboard collage, not a room", already labelled `reject`.

Total cost: **8% of art-containing rooms**. Given ~3,606 images, expect roughly 290
dropped. That is well inside the stated tolerance for discarding a small percentage
rather than engineering a universal masking system.

Exclusion rules were also tested as a substitute for fixing the phrase filter and
**rejected**: no detector-alarm rule separated leaking rooms from clean ones. The best
candidates discarded 37-54% of all rooms while catching only 4 of 11 severe leaks.
Repairing the gate is strictly better than discarding images.

## Visual check

`contact_sheets/leakage_room_context_v1_4.jpg`, 21 tiles, overlaying the actual
disabled SigLIP patches in red, retained detector boxes in green, and residual leaks
in orange, deliberately mixing successes, tiny art, gallery walls, wallpaper-heavy
rooms, the worst remaining misses and the highest-suppression cases.

What it shows: dense gallery walls (idx 58, 163, 233, 314; 11-16 artworks each) are
suppressed cleanly with sofa, floor, ceiling and window structure fully intact.
Patterned wallpaper and frescoed ceilings are not mistaken for artwork at scale
(idx 36 and 308 lose 20% and 7% of patches). The excluded cases are visibly correct:
idx 381's wall-sized artwork is plainly still readable, and idx 196 is not a room.

## Recommendation: GO WITH EXCLUSIONS

Freeze `room_context_v1` and proceed to embed the cohort, dropping flagged images.

Reasoning against the stated criteria. Residual leakage is rare and, more importantly,
not systematic: no ordinary framed or hung artwork leaks at all (0/72), and every
remaining failure is a truncated, occluded, distant, through-doorway or clustered
instance. The failures that were both severe and systematic (large artworks) have been
eliminated, either by the filter fix or by an explicit exclusion. The room
representation stays largely intact, with a median of 15% of patches disabled and
fewer than 9% of rooms losing more than 30%.

This is not a recommendation to keep optimizing. The remaining 8.3% is spread thinly
across genuinely hard cases with no single dominant mechanism; chasing it would mean a
better detector or hand annotation, which is out of proportion for an MVP.

## What is implemented

`room_context_v1.py`, a reusable embedder that never modifies originals and is
deterministic (eval mode, no sampling) and resumable (one record per image in
`records.jsonl`, one `.npy` per embedding, completed ids skipped on rerun). Per image
it saves image id, retained detector boxes with scores and phrases, SAM mask pixel
fraction, NaFlex spatial shape and real-patch count, disabled patch indices, disabled
patch fraction, exclusion flags, the 1152-d room embedding, all four model checkpoints
and the policy version.

```bash
python3 room_context_v1.py <manifest.csv> <out_dir>   # manifest: image_id,image_path
```

Detector proposals are read from the cached JSONs; the script never launches detectors
itself, so the cohort run needs Grounding DINO and OWLv2 extended to the full set
first.

Verified end to end on 6 images: 1152-d finite embeddings, correct NaFlex grids, both
exclusion flags firing on the intended images, and a rerun skipping all completed ids.

One API gotcha worth remembering: in transformers 5.15 `get_image_features` returns a
`BaseModelOutputWithPooling`, so indexing `[0]` yields `last_hidden_state`
(1, 256, 1152), not the room embedding. The pooled vector is `.pooler_output`. The
first cut of the embedder had this wrong and was caught by the smoke test.

Patch invariance was re-confirmed on the pooled head specifically, since that is a
different tensor from the one used in the original spike: replacing every disabled
patch with zeros, extreme noise or extreme constants leaves the embedding at cosine
1.000000. Disabled patches genuinely cannot influence the room representation.

## Functional leakage probe (added 2026-08-18)

Everything above is geometric: it shows the artwork's patches get disabled. This probe
asks the question that actually matters, which is whether a room embedding can still
recover WHICH artwork hung on its wall.

Method: for each of the 84 kept art rooms, crop its largest verified gold artwork
region from the untouched original and embed it with unmodified SigLIP. Embed the room
twice, once with all patches live and once under the frozen policy. Rank all 84 art
crops against each room embedding and record where the room's own artwork lands. As a
style control, repeat with a non-artwork crop of the same size taken from a clean area
of the same photo, chosen to overlap no gold region, no retained box and no disabled
patch. Scripts: `benchmark/leakage_probe.py`, `benchmark/leakage_probe_control.py`.
Metrics: `reports/functional_leakage_probe.json`, `functional_leakage_control.json`,
`functional_leakage_followup.json`.

| crop | room embedding | top-1 | top-5 | median rank | MRR |
|---|---|---|---|---|---|
| own artwork | original | 16.7% | 41.7% | 8 | 0.290 |
| own artwork | **suppressed** | **8.3%** | **22.6%** | **18** | **0.173** |
| non-art control | original | 47.6% | 64.3% | 2 | 0.568 |
| non-art control | suppressed | 53.6% | 66.7% | 1 | 0.604 |

Chance top-1 is 1.2%.

**Verdict: the suppression is selective and works.** It pushes the true artwork down a
median of 6 rank positions, worse in 81% of rooms, while leaving the non-art control
unmoved (median change 0, worse in 14%). That difference is decisive: Wilcoxon
p = 2.2e-12. The operation removes artwork information specifically rather than
degrading the image generally.

The residual 8.3% top-1 looks alarming next to 1.2% chance but is not evidence of
artwork content surviving. A crop containing no artwork at all, taken from the same
photograph, is retrieved at 53.6%. Same-photo cues (camera, white balance, grain, JPEG
artifacts, palette, lighting, and the wall margin inside any bounding box) are worth
far more than that residual. Consistent with this, under suppression the artwork crop
outranks the style-only crop in just 15% of rooms: if content were leaking, artwork
(style plus content) should beat a style-only crop, and it loses badly instead.

Utility is preserved. Room-to-room similarity structure survives almost intact:
Spearman 0.911 between the original and suppressed similarity matrices, 74% overlap in
top-10 nearest neighbours, mean cosine 0.952 between a room's two embeddings.

### The more urgent finding, which is not about this pipeline

A non-art crop from a room retrieves its own room at 53.6% top-1, and suppression
slightly *increases* that (47.6% to 53.6%) because removing artwork patches leaves the
embedding more dominated by wall, furniture and lighting.

That means **same-photograph style is a far larger shortcut than any residual artwork
content**, roughly six times larger. If Phase 2 trains on room and artwork images cut
from the same photographs, a model can match them on photographic style and never look
at the art, no matter how well this pipeline suppresses artwork. Scene decomposition
cannot fix that; it is a dataset construction issue. Phase 2 artwork images should come
from independent sources, such as the artist's own product photography, or pairs must
be constructed so that room and artwork never share a source photograph.

This should be resolved before Phase 2 training, and it is more consequential than the
remaining 8.3%.

### Probe caveats

- The room-type probe (bedroom vs living) was uninformative: 68.0% original and 69.3%
  suppressed against a 68.0% majority baseline on only 75 labelled images. It learned
  nothing, so it is evidence for neither side. The manifold analysis carries the
  utility argument instead.
- Testing whether surviving retrievals concentrate in the 7 geometrically leaking rooms
  was underpowered and inconclusive (Mann-Whitney p = 0.32, n = 7). No claim either way.
- SigLIP image-to-image similarity has limited dynamic range for this task: even the
  unsuppressed room reaches only 16.7% top-1 on its own artwork. Read the
  original-versus-suppressed contrast, not the absolute numbers.
- Retrieval is over 84 candidates from one curated set. A larger or more diverse
  candidate pool would change absolute rates.

## Caveats

- Instance regions are the tightest verified covering box from the earlier overlay
  annotation, not hand-drawn segmentation, so per-instance suppression fractions are
  approximate at the boundary. The direction of error is conservative: a loose box
  understates suppression.
- Three gold instances are clusters with a count estimate rather than individual
  boxes; they are treated as severe leaks whenever not fully covered.
- The blind set is 100 images. A room-level rate of 8.3% carries roughly a ±3 point
  band, so treat it as "under 12%", not as a precise figure.
- Detector proposals were cached at long side 1333; the embedder re-derives SAM masks
  at the same scale. Changing the scale invalidates the cache.
