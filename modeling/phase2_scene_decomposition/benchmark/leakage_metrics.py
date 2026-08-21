"""Blind-set leakage + context-destruction metrics for room_context_v1.

Joins:
  blind_gold_100.json          independent instance gold (what art exists)
  coverage_{det}_chunk*.json   instance -> best covering kept-box id (location proxy)
  kept_csheets_{det}.json      kept-box geometry for those ids
  patchmask_cache/*.json       what the frozen policy actually disables in SigLIP

Per instance, the reference region is the tightest non-partial covering box
recorded by either detector (annotated from overlays, independent of the new
filter). Suppression = fraction of that region covered by DISABLED SigLIP
patches. This measures what SigLIP can still see: a SAM mask that never
disables a patch counts as visible.

Leak bands per instance: suppressed (>=0.8), partial (0.5-0.8), visible (<0.5).
Headline (strict): instance leaks if visible (<0.5), OR only-partial coverage
boxes, OR cluster frac_covered < 1, OR missed by both detectors.
Loose variant: leak only if suppression < 0.5 of whatever region we have
(clusters need frac_covered >= 0.5).
"""
import csv, json, os, sys
from collections import Counter
import numpy as np

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/reports"
VERSION = sys.argv[1] if len(sys.argv) > 1 else "room_context_v1"
CACHE = os.path.join(BASE, "patchmask_cache" if VERSION == "room_context_v1"
                     else f"patchmask_cache_{VERSION.split('_v')[-1]}")
SUPP_FULL, SUPP_OK = 0.8, 0.5

gold = {b["idx"]: b for b in json.load(open(os.path.join(BASE, "blind_gold_100.json")))}
rows = {int(r["idx"]): r for r in csv.DictReader(open(os.path.join(BASE, "blind_subset.csv")))}
kept = {d: json.load(open(os.path.join(BASE, f"kept_csheets_{d}.json"))) for d in ("gdino", "owlv2")}
cov = {}
for det in ("gdino", "owlv2"):
    cov[det] = {}
    for c in range(5):
        for rec in json.load(open(os.path.join(BASE, f"coverage_{det}_chunk{c}.json"))):
            cov[det][rec["idx"]] = {e["id"]: e for e in rec["cov"]}
cache = {}
for idx in gold:
    p = os.path.join(CACHE, f"{idx:03d}.json")
    cache[idx] = json.load(open(p))


def region_fracs(idx, box):
    """(disabled_frac, sam_frac, retained_overlap) of a normalized box region."""
    c = cache[idx]
    gh, gw = c["grid"]
    cell = np.array(c["cell_sam_frac"], np.float32).reshape(gh, gw)
    dis = np.zeros(gh * gw, bool)
    dis[c["disabled_patches"]] = True
    dis = dis.reshape(gh, gw)
    x0, y0, x1, y1 = [min(1.0, max(0.0, v)) for v in box]
    if x1 <= x0 or y1 <= y0:
        return 0.0, 0.0, 0.0
    # overlap of the box with each cell, cells span [j/gw,(j+1)/gw] x [i/gh,(i+1)/gh]
    xs = np.clip(np.minimum(x1, (np.arange(gw) + 1) / gw) - np.maximum(x0, np.arange(gw) / gw), 0, None)
    ys = np.clip(np.minimum(y1, (np.arange(gh) + 1) / gh) - np.maximum(y0, np.arange(gh) / gh), 0, None)
    w = np.outer(ys, xs)                       # cell-overlap areas
    a = w.sum()
    ret = 0.0
    for b in c["retained_boxes"]:
        u0, v0, u1, v1 = b["box"]
        ix = max(0, min(x1, u1) - max(x0, u0))
        iy = max(0, min(y1, v1) - max(y0, v0))
        ret = max(ret, ix * iy / max(1e-9, (x1 - x0) * (y1 - y0)))
    return float((w * dis).sum() / a), float((w * cell).sum() / a), ret


def instance_region(idx, iid):
    """Tightest covering box; prefer non-partial. -> (box, partial_only, missing)"""
    cands, partials = [], []
    image_id = rows[idx]["image_id"]
    for det in ("gdino", "owlv2"):
        e = cov[det].get(idx, {}).get(iid)
        if not e or e.get("box") is None:
            continue
        b = kept[det][image_id][int(e["box"][1:])]["box"]
        (partials if e.get("partial") else cands).append(b)
    if cands:
        return min(cands, key=lambda b: (b[2] - b[0]) * (b[3] - b[1])), False, False
    if partials:
        return min(partials, key=lambda b: (b[2] - b[0]) * (b[3] - b[1])), True, False
    return None, False, True


def classify(idx, inst):
    iid = inst["id"]
    rec = {"idx": idx, "id": iid, "size": inst.get("size"), "kind": inst["kind"],
           "flags": inst.get("flags", []), "gallery": gold[idx].get("gallery_wall", False),
           "label": rows[idx]["label"], "loc": inst["loc"][:70]}
    if inst["kind"] == "cluster":
        fr = max((cov[d].get(idx, {}).get(iid, {}) or {}).get("frac_covered", 0) or 0
                 for d in ("gdino", "owlv2"))
        # no box geometry for clusters: treat an uncovered cluster as severe
        rec.update(supp=None, reason="cluster_undercovered", visible_patch_equiv=None,
                   leak_strict=fr < 1.0, leak_loose=fr < 0.5, frac_covered=fr)
        return rec
    box, partial_only, missing = instance_region(idx, iid)
    if missing:
        rec.update(supp=0.0, reason="detector_missed_both", visible_patch_equiv=None,
                   leak_strict=True, leak_loose=True)
        return rec
    supp, sam, ret = region_fracs(idx, box)
    ar = (box[2] - box[0]) * (box[3] - box[1])
    rec.update(supp=round(supp, 3), sam=round(sam, 3), retained_overlap=round(ret, 3),
               region_box=box, partial_only=partial_only, region_area=round(ar, 4),
               # how much of the artwork SigLIP can still see, in patch-equivalents
               visible_patch_equiv=round(ar * (1 - supp) * cache[idx]["n_real_patches"], 1))
    if supp >= SUPP_OK:
        reason = "suppressed" if supp >= SUPP_FULL else "partially_suppressed"
    elif ret < 0.5:
        reason = "box_filtered_out"
    elif sam < 0.25:
        reason = "sam_undersegmented"
    else:
        reason = "patch_rule_gap"
    rec["reason"] = reason
    rec["leak_strict"] = partial_only or supp < SUPP_OK
    rec["leak_loose"] = supp < SUPP_OK
    return rec


def rate(insts, key):
    n = len(insts)
    return {"n": n, "leak": sum(i[key] for i in insts),
            "rate": round(sum(i[key] for i in insts) / n, 4) if n else None}


def main():
    insts = [classify(idx, i) for idx, b in sorted(gold.items()) for i in b["instances"]]
    # severity gate: a leak is MATERIAL if SigLIP can still see >= MATERIAL_PE
    # patch-equivalents of the artwork (clusters/full misses count as material)
    MATERIAL_PE = 4.0
    for i in insts:
        v = i.get("visible_patch_equiv")
        i["leak_material"] = bool(i["leak_strict"]) and (v is None or v >= MATERIAL_PE)

    def room_rates(key, only_strong=False):
        art, dirty, dirty_rooms = 0, 0, []
        for idx, b in sorted(gold.items()):
            if not b["instances"]:
                continue
            if only_strong and rows[idx]["label"] != "strong":
                continue
            art += 1
            leaks = [i for i in insts if i["idx"] == idx and i[key]]
            if leaks:
                dirty += 1
                dirty_rooms.append({"idx": idx, "n_leaks": len(leaks),
                                    "reasons": sorted({l["reason"] for l in leaks}),
                                    "gallery": b.get("gallery_wall", False),
                                    "leak_ids": [l["id"] for l in leaks]})
        return {"n_art_rooms": art, "n_dirty": dirty, "rate": round(dirty / art, 4),
                "dirty_rooms": dirty_rooms}

    fr = [cache[i]["disabled_fraction"] for i in sorted(gold)]
    fra = np.array(fr)
    normal = [i for i in insts if i["kind"] in ("framed", "photo", "poster")
              and not i["flags"] and not i["gallery"]]
    res = {
        "policy_version": VERSION,
        "definitions": {"suppressed": f">={SUPP_FULL} of instance region under disabled patches",
                        "leak_strict": f"supp<{SUPP_OK} or partial-only box or cluster frac<1 or missed",
                        "leak_loose": f"supp<{SUPP_OK} (clusters: frac_covered<0.5)"},
        "instances": {
            "n": len(insts),
            "coverage_strict": round(1 - sum(i["leak_strict"] for i in insts) / len(insts), 4),
            "coverage_loose": round(1 - sum(i["leak_loose"] for i in insts) / len(insts), 4),
            "supp_bands": dict(Counter(
                "suppressed_full" if (i["supp"] is not None and i["supp"] >= SUPP_FULL)
                else "suppressed_ok" if (i["supp"] is not None and i["supp"] >= SUPP_OK)
                else "visible" for i in insts)),
            "reasons": dict(Counter(i["reason"] for i in insts if i["leak_strict"])),
            "by_size": {s: rate([i for i in insts if i["size"] == s], "leak_strict")
                        for s in ("tiny", "small", "medium", "large")},
            "gallery_rooms": rate([i for i in insts if i["gallery"]], "leak_strict"),
            "truncated": rate([i for i in insts if "truncated" in i["flags"]], "leak_strict"),
            "normal_framed": rate(normal, "leak_strict"),
            "leaning": rate([i for i in insts if i["kind"] == "leaning"], "leak_strict"),
            "through_doorway": rate([i for i in insts if "through_doorway" in i["flags"]], "leak_strict"),
            "n_material_leaks": sum(i["leak_material"] for i in insts),
            "material_by_size": {s: rate([i for i in insts if i["size"] == s], "leak_material")
                                 for s in ("tiny", "small", "medium", "large")},
            "normal_framed_material": rate(normal, "leak_material"),
        },
        "rooms_material": room_rates("leak_material"),
        "rooms_material_strong": room_rates("leak_material", True),
        "rooms_strict": room_rates("leak_strict"),
        "rooms_strict_strong": room_rates("leak_strict", True),
        "rooms_loose": room_rates("leak_loose"),
        "rooms_loose_strong": room_rates("leak_loose", True),
        "context_destruction": {
            "mean_disabled_frac": round(float(fra.mean()), 4),
            "median": round(float(np.median(fra)), 4),
            "p90": round(float(np.percentile(fra, 90)), 4),
            "max": round(float(fra.max()), 4),
            "pct_rooms_over_20": round(float((fra > 0.20).mean() * 100), 1),
            "pct_rooms_over_30": round(float((fra > 0.30).mean() * 100), 1),
        },
        "per_instance": insts,
    }
    os.makedirs(OUT, exist_ok=True)
    json.dump(res, open(os.path.join(OUT, f"leakage_{VERSION}.json"), "w"), indent=1)

    I = res["instances"]
    print(f"instances: {I['n']}  coverage strict {I['coverage_strict']}  loose {I['coverage_loose']}")
    print("bands:", I["supp_bands"], "\nleak reasons:", I["reasons"])
    for k in ("by_size", "gallery_rooms", "truncated", "normal_framed", "leaning", "through_doorway"):
        print(f"  {k}: {I[k]}")
    print(f"  material leaks (>= {MATERIAL_PE} visible patch-equiv): {I['n_material_leaks']}"
          f"  normal_framed_material {I['normal_framed_material']}")
    for k in ("rooms_material", "rooms_material_strong", "rooms_strict",
              "rooms_strict_strong", "rooms_loose", "rooms_loose_strong"):
        r = res[k]
        print(f"{k}: {r['n_dirty']}/{r['n_art_rooms']} = {r['rate']}")
    print("dirty rooms (material):")
    for d in res["rooms_material"]["dirty_rooms"]:
        print("  ", d)
    print("worst residual visibility:")
    for i in sorted((i for i in insts if i["leak_strict"]),
                    key=lambda i: -(i.get("visible_patch_equiv") or 999))[:10]:
        print(f"   idx {i['idx']} {i['id']} {i['size']} {i['kind']} {i['flags']} "
              f"supp={i['supp']} vis_pe={i.get('visible_patch_equiv')} ({i['reason']})")
    print("context:", res["context_destruction"])


if __name__ == "__main__":
    main()
