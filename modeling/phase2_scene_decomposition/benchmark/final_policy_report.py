"""Final frozen-policy report: room_context_v1 (= v1.4 filter + oversized-art exclusion).

Combines the per-image patch cache with the blind gold to produce the numbers that
go into scene_decomposition_findings.md, before and after the exclusion rule.

Exclusion rule (computable at inference, no gold needed): drop the image if any raw
detector proposal has score >= 0.36 and normalized area > 0.20 and ends up less than
35% covered by disabled SigLIP patches. That is "a large, confident, art-like region
this policy did not suppress" -- murals, oversized canvases, mural-scale wallpaper.
"""
import csv, json, os
from collections import Counter
import numpy as np

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/reports"
CACHE = os.path.join(BASE, "patchmask_cache_1_4")
EXCL = {"score": 0.36, "area": 0.20, "supp": 0.35, "max_disabled_fraction": 0.60}

gold = {b["idx"]: b for b in json.load(open(os.path.join(BASE, "blind_gold_100.json")))}
rows = {int(r["idx"]): r for r in csv.DictReader(open(os.path.join(BASE, "blind_subset.csv")))}
rep = json.load(open(os.path.join(OUT, "leakage_room_context_v1_4.json")))
cache = {i: json.load(open(os.path.join(CACHE, f"{i:03d}.json"))) for i in gold}
P = {d: json.load(open(os.path.join(BASE, f"proposals_{f}.json")))["proposals"]
     for d, f in (("gdino", "gdino_tiny"), ("owlv2", "owlv2_base"))}


def supp_of_box(c, box):
    gh, gw = c["grid"]
    dis = np.zeros(gh * gw, bool)
    dis[c["disabled_patches"]] = True
    dis = dis.reshape(gh, gw)
    x0, y0, x1, y1 = [min(1, max(0, v)) for v in box]
    if x1 <= x0 or y1 <= y0:
        return 1.0
    xs = np.clip(np.minimum(x1, (np.arange(gw) + 1) / gw) - np.maximum(x0, np.arange(gw) / gw), 0, None)
    ys = np.clip(np.minimum(y1, (np.arange(gh) + 1) / gh) - np.maximum(y0, np.arange(gh) / gh), 0, None)
    w = np.outer(ys, xs)
    return float((w * dis).sum() / w.sum())


def excluded(idx):
    c = cache[idx]
    # safety valve: nothing usable left of the room representation
    if c["disabled_fraction"] > EXCL["max_disabled_fraction"]:
        return True
    for det in ("gdino", "owlv2"):
        for d in P[det].get(rows[idx]["image_id"], []):
            x0, y0, x1, y1 = d["box"]
            if d["score"] >= EXCL["score"] and (x1 - x0) * (y1 - y0) > EXCL["area"] \
                    and supp_of_box(c, d["box"]) < EXCL["supp"]:
                return True
    return False


def main():
    insts = rep["per_instance"]
    ex = {i for i in gold if excluded(i)}
    art = [i for i in sorted(gold) if gold[i]["instances"]]
    strong = [i for i in art if rows[i]["label"] == "strong"]

    def block(pool, name):
        leaky_m = {i for i in pool if any(x["idx"] == i and x["leak_material"] for x in insts)}
        leaky_s = {i for i in pool if any(x["idx"] == i and x["leak_strict"] for x in insts)}
        return {"name": name, "n_rooms": len(pool),
                "material_leak_rooms": len(leaky_m),
                "material_leak_rate": round(len(leaky_m) / len(pool), 4) if pool else None,
                "strict_leak_rooms": len(leaky_s),
                "strict_leak_rate": round(len(leaky_s) / len(pool), 4) if pool else None,
                "leaky_idx": sorted(leaky_m)}

    kept_art = [i for i in art if i not in ex]
    kept_strong = [i for i in strong if i not in ex]
    kept_all = [i for i in sorted(gold) if i not in ex]
    ins_kept = [x for x in insts if x["idx"] not in ex]

    fr_all = np.array([cache[i]["disabled_fraction"] for i in sorted(gold)])
    fr_kept = np.array([cache[i]["disabled_fraction"] for i in kept_all])

    def ctx(a):
        return {"mean": round(float(a.mean()), 4), "median": round(float(np.median(a)), 4),
                "p90": round(float(np.percentile(a, 90)), 4), "max": round(float(a.max()), 4),
                "pct_over_20": round(float((a > 0.20).mean() * 100), 1),
                "pct_over_30": round(float((a > 0.30).mean() * 100), 1)}

    res = {
        "policy_version": "room_context_v1",
        "filter": "retain-phrase score>=0.20 area<=0.50; broad-phrase score>=0.33 area<=0.12; dedup IoU 0.8",
        "exclusion_rule": EXCL,
        "n_excluded_of_100": len(ex),
        "excluded_idx": sorted(ex),
        "excluded_art_rooms": len(ex & set(art)),
        "exclusion_rate_art": round(len(ex & set(art)) / len(art), 4),
        "before_exclusion": {"all_art": block(art, "all art rooms"),
                             "strong": block(strong, "strong art rooms")},
        "after_exclusion": {"all_art": block(kept_art, "all art rooms, kept"),
                            "strong": block(kept_strong, "strong art rooms, kept")},
        "instances_after_exclusion": {
            "n": len(ins_kept),
            "coverage_strict": round(1 - sum(x["leak_strict"] for x in ins_kept) / len(ins_kept), 4),
            "n_material_leaks": sum(x["leak_material"] for x in ins_kept),
            "by_size": {s: {"n": sum(1 for x in ins_kept if x["size"] == s),
                            "leak": sum(1 for x in ins_kept if x["size"] == s and x["leak_strict"])}
                        for s in ("tiny", "small", "medium", "large")},
            "normal_framed_leaks": sum(1 for x in ins_kept if x["kind"] in ("framed", "photo", "poster")
                                       and not x["flags"] and not x["gallery"] and x["leak_strict"]),
            "normal_framed_n": sum(1 for x in ins_kept if x["kind"] in ("framed", "photo", "poster")
                                   and not x["flags"] and not x["gallery"]),
            "residual_leak_reasons": dict(Counter(x["reason"] for x in ins_kept if x["leak_strict"])),
        },
        "context_all_100": ctx(fr_all),
        "context_after_exclusion": ctx(fr_kept),
    }
    json.dump(res, open(os.path.join(OUT, "final_room_context_v1.json"), "w"), indent=1)

    print(f"excluded {len(ex)}/100 images ({len(ex & set(art))}/{len(art)} art rooms = "
          f"{res['exclusion_rate_art']:.0%}): {sorted(ex)}")
    for phase in ("before_exclusion", "after_exclusion"):
        for k in ("all_art", "strong"):
            b = res[phase][k]
            print(f"  {phase:<17} {b['name']:<22} n={b['n_rooms']:>3}  material {b['material_leak_rooms']:>2} "
                  f"({b['material_leak_rate']:.1%})  strict {b['strict_leak_rooms']:>2} ({b['strict_leak_rate']:.1%})")
    I = res["instances_after_exclusion"]
    print(f"instances kept {I['n']}: coverage {I['coverage_strict']:.1%}, material leaks {I['n_material_leaks']}, "
          f"normal framed leaks {I['normal_framed_leaks']}/{I['normal_framed_n']}")
    print("  by size:", I["by_size"])
    print("  residual reasons:", I["residual_leak_reasons"])
    print("context all100:", res["context_all_100"])
    print("context kept  :", res["context_after_exclusion"])


if __name__ == "__main__":
    main()
