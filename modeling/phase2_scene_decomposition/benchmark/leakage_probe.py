"""Functional leakage probe for room_context_v1.

Geometric validation showed the artwork patches get disabled. This asks the question
that actually matters downstream: can a room embedding still recover WHICH artwork was
on its wall?

For every art room we embed its primary artwork crop (largest verified gold region,
cropped from the untouched original) with unmodified SigLIP, and embed the room twice,
once with all patches live and once under the frozen suppression policy. Then we rank
every art crop against every room embedding.

  original room  -> own artwork should rank high   (the shortcut Phase 2 must not have)
  suppressed room -> own artwork should fall to chance

The ORIGINAL embedding is the control, not a fixed chance line: rooms and their art
share lighting, palette and photographic style, so a perfectly suppressed room still
retains a similarity floor. What matters is how much of the original advantage is gone.

Also reports two utility measures on the same embeddings:
  - room-manifold preservation: Spearman correlation between the original and
    suppressed room-to-room similarity rankings (label-free)
  - room-type probe: bedroom vs living-room logistic regression, cross-validated

Embeddings are cached in embeddings_probe.npz; delete it to recompute.
Usage: python3 leakage_probe.py
"""
import csv, json, os
import numpy as np
import torch
from PIL import Image

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/reports"
CACHE = os.path.join(BASE, "patchmask_cache_1_4")
EMB = os.path.join(BASE, "embeddings_probe.npz")
SIGLIP = "google/siglip2-so400m-patch16-naflex"
Image.MAX_IMAGE_PIXELS = None
torch.set_num_threads(16)

rows = {int(r["idx"]): r for r in csv.DictReader(open(os.path.join(BASE, "blind_subset.csv")))}
rep = json.load(open(os.path.join(OUT, "leakage_room_context_v1_4.json")))
fin = json.load(open(os.path.join(OUT, "final_room_context_v1.json")))
EXCLUDED = set(fin["excluded_idx"])


def primary_art_region(idx):
    """Largest verified gold artwork region for this room, or None."""
    best = None
    for x in rep["per_instance"]:
        if x["idx"] != idx or not x.get("region_box"):
            continue
        b = x["region_box"]
        a = (b[2] - b[0]) * (b[3] - b[1])
        if best is None or a > best[0]:
            best = (a, b, x["id"])
    return None if best is None else {"area": best[0], "box": best[1], "id": best[2]}


def compute_embeddings():
    from transformers import AutoProcessor, AutoModel
    proc = AutoProcessor.from_pretrained(SIGLIP)
    mod = AutoModel.from_pretrained(SIGLIP).eval()

    def embed(img, disabled=None):
        enc = proc(images=img, return_tensors="pt")
        attn = enc["pixel_attention_mask"].clone()
        if disabled is not None and len(disabled):
            attn[0, disabled] = 0
        with torch.no_grad():
            e = mod.get_image_features(pixel_values=enc["pixel_values"],
                                       pixel_attention_mask=attn,
                                       spatial_shapes=enc["spatial_shapes"]).pooler_output[0]
        return (e / e.norm()).float().numpy()

    idxs, orig, supp, art_idxs, art = [], [], [], [], []
    for n, idx in enumerate(sorted(rows)):
        c = json.load(open(os.path.join(CACHE, f"{idx:03d}.json")))
        img = Image.open(rows[idx]["image_path"]).convert("RGB")
        idxs.append(idx)
        orig.append(embed(img))
        supp.append(embed(img, c["disabled_patches"]))
        reg = primary_art_region(idx)
        if reg is not None:
            W, H = img.size
            x0, y0, x1, y1 = reg["box"]
            crop = img.crop((int(x0 * W), int(y0 * H), int(np.ceil(x1 * W)), int(np.ceil(y1 * H))))
            if crop.size[0] >= 16 and crop.size[1] >= 16:
                art_idxs.append(idx)
                art.append(embed(crop))
        print(f"[{n+1}/{len(rows)}] idx {idx}", flush=True)
    np.savez(EMB, idxs=np.array(idxs), orig=np.array(orig), supp=np.array(supp),
             art_idxs=np.array(art_idxs), art=np.array(art))
    print("saved", EMB)


def ranks_of_own(room_emb, room_idxs, art_emb, art_idxs):
    """For each room that has an art crop, the 1-based rank of its OWN crop."""
    pos = {a: i for i, a in enumerate(art_idxs)}
    out = {}
    for i, idx in enumerate(room_idxs):
        if idx not in pos:
            continue
        sims = art_emb @ room_emb[i]
        own = sims[pos[idx]]
        out[idx] = int((sims > own).sum()) + 1
    return out


def retrieval_stats(r, n_cand):
    v = np.array(sorted(r.values()), float)
    return {"n": len(v), "n_candidates": n_cand,
            "top1": round(float((v == 1).mean()), 4),
            "top5": round(float((v <= 5).mean()), 4),
            "top10": round(float((v <= 10).mean()), 4),
            "median_rank": float(np.median(v)),
            "mean_reciprocal_rank": round(float((1 / v).mean()), 4),
            "median_percentile": round(float(np.median(v) / n_cand), 4)}


def main():
    if not os.path.exists(EMB):
        compute_embeddings()
    d = np.load(EMB)
    idxs, orig, supp = list(d["idxs"]), d["orig"], d["supp"]
    art_idxs, art = list(d["art_idxs"]), d["art"]

    def block(keep):
        ri = [i for i in idxs if i in keep]
        rmask = [idxs.index(i) for i in ri]
        ai = [i for i in art_idxs if i in keep]
        amask = [art_idxs.index(i) for i in ai]
        A, N = art[amask], len(ai)
        ro = ranks_of_own(orig[rmask], ri, A, ai)
        rs = ranks_of_own(supp[rmask], ri, A, ai)
        so, ss = retrieval_stats(ro, N), retrieval_stats(rs, N)
        # paired: how often does suppression push the true artwork further away
        pairs = [(ro[k], rs[k]) for k in ro if k in rs]
        worse = sum(1 for a, b in pairs if b > a)
        return {"retrieval_original": so, "retrieval_suppressed": ss,
                "chance_top1": round(1 / N, 4),
                "top1_drop": round(so["top1"] - ss["top1"], 4),
                "mrr_drop": round(so["mean_reciprocal_rank"] - ss["mean_reciprocal_rank"], 4),
                "pct_rank_worsened_by_suppression": round(worse / len(pairs), 4),
                "n_pairs": len(pairs),
                "per_room_ranks": {str(k): [ro[k], rs[k]] for k in sorted(ro)}}

    all_idx = set(idxs)
    kept_idx = all_idx - EXCLUDED
    res = {"policy_version": "room_context_v1", "siglip": SIGLIP,
           "all_rooms": block(all_idx), "kept_rooms_after_exclusions": block(kept_idx)}

    # utility 1: does the room-to-room similarity structure survive?
    from scipy.stats import spearmanr
    So = orig @ orig.T
    Ss = supp @ supp.T
    iu = np.triu_indices(len(idxs), 1)
    rho = spearmanr(So[iu], Ss[iu]).statistic
    nn_keep = []
    for i in range(len(idxs)):
        a = np.argsort(-So[i]); b = np.argsort(-Ss[i])
        a = [x for x in a if x != i][:10]; b = [x for x in b if x != i][:10]
        nn_keep.append(len(set(a) & set(b)) / 10)
    res["utility_room_manifold"] = {
        "spearman_pairwise_similarity": round(float(rho), 4),
        "mean_top10_neighbor_overlap": round(float(np.mean(nn_keep)), 4),
        "mean_cosine_orig_vs_suppressed": round(float((orig * supp).sum(1).mean()), 4)}

    # utility 2: room-type probe (bedroom vs living), same folds for both embeddings
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import cross_val_score, StratifiedKFold
    y, keep = [], []
    for i, idx in enumerate(idxs):
        iid = rows[idx]["image_id"]
        if "bedroom" in iid:
            y.append(0); keep.append(i)
        elif "living" in iid:
            y.append(1); keep.append(i)
    y = np.array(y)
    cv = StratifiedKFold(5, shuffle=True, random_state=0)
    clf = lambda: LogisticRegression(max_iter=2000, C=1.0)
    res["utility_roomtype_probe"] = {
        "n": int(len(y)), "n_bedroom": int((y == 0).sum()), "n_living": int((y == 1).sum()),
        "acc_original": round(float(cross_val_score(clf(), orig[keep], y, cv=cv).mean()), 4),
        "acc_suppressed": round(float(cross_val_score(clf(), supp[keep], y, cv=cv).mean()), 4),
        "majority_baseline": round(float(max((y == 0).mean(), (y == 1).mean())), 4)}

    json.dump(res, open(os.path.join(OUT, "functional_leakage_probe.json"), "w"), indent=1)

    for name in ("all_rooms", "kept_rooms_after_exclusions"):
        b = res[name]
        o, s = b["retrieval_original"], b["retrieval_suppressed"]
        print(f"\n=== {name} (n={o['n']} rooms, {o['n_candidates']} art candidates, "
              f"chance top1={b['chance_top1']:.1%}) ===")
        print(f"  {'':<12}{'top1':>8}{'top5':>8}{'top10':>8}{'medRank':>9}{'MRR':>8}")
        print(f"  {'original':<12}{o['top1']:>8.1%}{o['top5']:>8.1%}{o['top10']:>8.1%}"
              f"{o['median_rank']:>9.0f}{o['mean_reciprocal_rank']:>8.3f}")
        print(f"  {'suppressed':<12}{s['top1']:>8.1%}{s['top5']:>8.1%}{s['top10']:>8.1%}"
              f"{s['median_rank']:>9.0f}{s['mean_reciprocal_rank']:>8.3f}")
        print(f"  suppression worsened the true artwork's rank in "
              f"{b['pct_rank_worsened_by_suppression']:.0%} of rooms")
    print("\nutility, room manifold:", res["utility_room_manifold"])
    print("utility, room-type probe:", res["utility_roomtype_probe"])


if __name__ == "__main__":
    main()
