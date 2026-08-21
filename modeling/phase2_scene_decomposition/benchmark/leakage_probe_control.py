"""Style control for the functional leakage probe.

The probe found that a suppressed room still retrieves its own artwork crop well above
chance. That number is uninterpretable on its own, because the art crop is cut from the
same photograph as the room: it shares camera, white balance, grain, JPEG artifacts,
palette and lighting, and its bounding box carries wall margin around the artwork.

So this asks the same retrieval question with a crop that contains NO artwork: a patch
of the same room, same size as the artwork crop, placed where nothing was detected and
no SigLIP patch was disabled.

  suppressed room -> own art crop     vs
  suppressed room -> own non-art crop

If the two match, the residual retrieval is photographic style and the artwork content
is genuinely gone. If the art crop is still retrieved better, real content is leaking.

Usage: python3 leakage_probe_control.py
"""
import csv, json, os
import numpy as np
import torch
from PIL import Image

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/reports"
CACHE = os.path.join(BASE, "patchmask_cache_1_4")
EMB = os.path.join(BASE, "embeddings_probe.npz")
CTRL = os.path.join(BASE, "embeddings_control.npz")
SIGLIP = "google/siglip2-so400m-patch16-naflex"
Image.MAX_IMAGE_PIXELS = None
torch.set_num_threads(16)
RNG = np.random.RandomState(0)

rows = {int(r["idx"]): r for r in csv.DictReader(open(os.path.join(BASE, "blind_subset.csv")))}
rep = json.load(open(os.path.join(OUT, "leakage_room_context_v1_4.json")))
fin = json.load(open(os.path.join(OUT, "final_room_context_v1.json")))
EXCLUDED = set(fin["excluded_idx"])
GRID = 100


def forbidden_mask(idx):
    """100x100 map of everything a control crop must avoid: any annotated artwork
    region, any retained detector box, and any disabled SigLIP patch."""
    m = np.zeros((GRID, GRID), bool)
    for x in rep["per_instance"]:
        if x["idx"] == idx and x.get("region_box"):
            x0, y0, x1, y1 = x["region_box"]
            m[int(y0 * GRID):int(np.ceil(y1 * GRID)), int(x0 * GRID):int(np.ceil(x1 * GRID))] = True
    c = json.load(open(os.path.join(CACHE, f"{idx:03d}.json")))
    for b in c["retained_boxes"]:
        x0, y0, x1, y1 = b["box"]
        m[int(y0 * GRID):int(np.ceil(y1 * GRID)), int(x0 * GRID):int(np.ceil(x1 * GRID))] = True
    gh, gw = c["grid"]
    dis = np.zeros(gh * gw, bool)
    dis[c["disabled_patches"]] = True
    dis = np.array(Image.fromarray((dis.reshape(gh, gw) * 255).astype(np.uint8))
                   .resize((GRID, GRID), Image.BILINEAR)) > 0
    return m | dis


def primary_art_box(idx):
    best = None
    for x in rep["per_instance"]:
        if x["idx"] != idx or not x.get("region_box"):
            continue
        b = x["region_box"]
        a = (b[2] - b[0]) * (b[3] - b[1])
        if best is None or a > best[0]:
            best = (a, b)
    return None if best is None else best[1]


def place_control(idx):
    """Same-size, same-aspect box in a clean area. Shrinks if nothing fits."""
    ab = primary_art_box(idx)
    if ab is None:
        return None
    m = forbidden_mask(idx)
    integ = m.cumsum(0).cumsum(1)

    def occupied(r0, c0, r1, c1):
        t = integ[r1 - 1, c1 - 1]
        if r0: t -= integ[r0 - 1, c1 - 1]
        if c0: t -= integ[r1 - 1, c0 - 1]
        if r0 and c0: t += integ[r0 - 1, c0 - 1]
        return t

    w0, h0 = ab[2] - ab[0], ab[3] - ab[1]
    for shrink in (1.0, 0.85, 0.7, 0.55, 0.4, 0.3):
        w = max(2, int(round(w0 * shrink * GRID)))
        h = max(2, int(round(h0 * shrink * GRID)))
        cands = []
        for r0 in range(0, GRID - h + 1, 2):
            for c0 in range(0, GRID - w + 1, 2):
                if occupied(r0, c0, r0 + h, c0 + w) == 0:
                    cands.append((r0, c0, h, w))
        if cands:
            r0, c0, h, w = cands[RNG.randint(len(cands))]
            return [c0 / GRID, r0 / GRID, (c0 + w) / GRID, (r0 + h) / GRID], round(shrink, 2)
    return None


def main():
    if not os.path.exists(CTRL):
        from transformers import AutoProcessor, AutoModel
        proc = AutoProcessor.from_pretrained(SIGLIP)
        mod = AutoModel.from_pretrained(SIGLIP).eval()

        def embed(img):
            enc = proc(images=img, return_tensors="pt")
            with torch.no_grad():
                e = mod.get_image_features(pixel_values=enc["pixel_values"],
                                           pixel_attention_mask=enc["pixel_attention_mask"],
                                           spatial_shapes=enc["spatial_shapes"]).pooler_output[0]
            return (e / e.norm()).float().numpy()

        ids, embs, shrinks = [], [], []
        art_idxs = list(np.load(EMB)["art_idxs"])
        for n, idx in enumerate(art_idxs):
            p = place_control(int(idx))
            if p is None:
                print(f"  idx {idx}: no clean placement, skipped", flush=True)
                continue
            box, sh = p
            img = Image.open(rows[int(idx)]["image_path"]).convert("RGB")
            W, H = img.size
            crop = img.crop((int(box[0] * W), int(box[1] * H),
                             int(np.ceil(box[2] * W)), int(np.ceil(box[3] * H))))
            if min(crop.size) < 16:
                continue
            ids.append(int(idx)); embs.append(embed(crop)); shrinks.append(sh)
            print(f"[{n+1}/{len(art_idxs)}] idx {idx} control crop shrink={sh}", flush=True)
        np.savez(CTRL, idxs=np.array(ids), emb=np.array(embs), shrink=np.array(shrinks))

    d, c = np.load(EMB), np.load(CTRL)
    idxs, orig, supp = list(d["idxs"]), d["orig"], d["supp"]
    art_idxs, art = list(d["art_idxs"]), d["art"]
    ctl_idxs, ctl = list(c["idxs"]), c["emb"]

    def ranks(room_emb, room_idx_list, cand_emb, cand_idx_list):
        pos = {a: i for i, a in enumerate(cand_idx_list)}
        out = {}
        for i, idx in enumerate(room_idx_list):
            if idx not in pos:
                continue
            sims = cand_emb @ room_emb[i]
            out[idx] = int((sims > sims[pos[idx]]).sum()) + 1
        return out

    def stats(r, n):
        v = np.array(sorted(r.values()), float)
        return {"n": len(v), "n_candidates": n,
                "top1": round(float((v == 1).mean()), 4),
                "top5": round(float((v <= 5).mean()), 4),
                "top10": round(float((v <= 10).mean()), 4),
                "median_rank": float(np.median(v)),
                "mrr": round(float((1 / v).mean()), 4)}

    # restrict every comparison to rooms that have BOTH an art crop and a control crop
    common = [i for i in art_idxs if i in set(ctl_idxs)]
    common = [i for i in common if i not in EXCLUDED]
    rmask = [idxs.index(i) for i in common]
    amask = [art_idxs.index(i) for i in common]
    cmask = [ctl_idxs.index(i) for i in common]
    A, C = art[amask], ctl[cmask]
    N = len(common)

    res = {"n_rooms": N, "note": "kept rooms with both an artwork crop and a clean control crop",
           "control_crop_shrink_mean": round(float(c["shrink"].mean()), 3),
           "art": {"original": stats(ranks(orig[rmask], common, A, common), N),
                   "suppressed": stats(ranks(supp[rmask], common, A, common), N)},
           "control_nonart": {"original": stats(ranks(orig[rmask], common, C, common), N),
                              "suppressed": stats(ranks(supp[rmask], common, C, common), N)},
           "chance_top1": round(1 / N, 4)}

    ra = ranks(supp[rmask], common, A, common)
    rc = ranks(supp[rmask], common, C, common)
    better = sum(1 for k in common if ra[k] < rc[k])
    res["suppressed_art_beats_control_pct"] = round(better / N, 4)
    from scipy.stats import wilcoxon
    res["wilcoxon_art_vs_control_suppressed_p"] = round(
        float(wilcoxon([ra[k] for k in common], [rc[k] for k in common]).pvalue), 5)

    json.dump(res, open(os.path.join(OUT, "functional_leakage_control.json"), "w"), indent=1)

    print(f"\n=== style control, {N} rooms, chance top1 = {res['chance_top1']:.1%} ===")
    print(f"  {'crop':<12}{'room':<12}{'top1':>8}{'top5':>8}{'top10':>8}{'medRank':>9}{'MRR':>8}")
    for kind in ("art", "control_nonart"):
        for room in ("original", "suppressed"):
            s = res[kind][room]
            print(f"  {kind:<12}{room:<12}{s['top1']:>8.1%}{s['top5']:>8.1%}"
                  f"{s['top10']:>8.1%}{s['median_rank']:>9.0f}{s['mrr']:>8.3f}")
    print(f"\n  under suppression, own ARTWORK outranks own non-art crop in "
          f"{res['suppressed_art_beats_control_pct']:.0%} of rooms "
          f"(Wilcoxon p={res['wilcoxon_art_vs_control_suppressed_p']})")


if __name__ == "__main__":
    main()
