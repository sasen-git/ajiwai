"""Aggregate the artwork-detection benchmark into final metrics.

Inputs (produced by annotation/judging waves):
  blind_gold_100.json                     independent exhaustive instance gold
  coverage_{det}_chunk{0..4}.json         best covering box score per instance
  precision_{det}.json                    sampled per-box verdicts (152-subset, even sheets)
  kept_vsheets_{det}.json                 NMS boxes for the 152-subset (scores for sweep)
  proposals_{det}.json                    raw proposals (mask-area sweep over all 400)
  audit_merged.csv                        source/label per idx

Outputs: reports/detection_benchmark.json + printed summary.

Metric families are kept separate per protocol:
  ABSOLUTE (blind gold): instance recall(t), image-level any-art-left(t) [headline],
    recall by size / gallery-wall / flags, shared misses.
  PROPOSAL-DERIVED (152 subset): on-art box precision(t), collateral profile,
    detector-to-detector IoU.
  UNSUPERVISED: masked-area fraction(t) over the full 400.
"""
import csv, json, os
import numpy as np

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/reports"
os.makedirs(OUT, exist_ok=True)
DETS = ("gdino", "owlv2")
THRESHOLDS = [round(t, 2) for t in np.arange(0.15, 0.51, 0.01)]
DILATE = 0.02  # mask dilation (fraction of image dimension per side)

audit = {int(r["idx"]): r for r in csv.DictReader(open(os.path.join(BASE, "audit_merged.csv")))}
blind = {b["idx"]: b for b in json.load(open(os.path.join(BASE, "blind_gold_100.json")))}


def load_coverage(det):
    cov = {}
    for c in range(5):
        for rec in json.load(open(os.path.join(BASE, f"coverage_{det}_chunk{c}.json"))):
            cov[rec["idx"]] = {e["id"]: e for e in rec["cov"]}
    return cov


def covered_score(entry, strict=True):
    """Return the score at/below which this instance counts as covered, or None."""
    if entry is None or entry.get("box") is None and "frac_covered" not in entry:
        return None
    if "frac_covered" in entry:  # cluster
        if entry["frac_covered"] >= (1.0 if strict else 0.5) and entry.get("score") is not None:
            return entry["score"]
        return None
    if strict and entry.get("partial"):
        return None
    return entry.get("score")


def recall_tables(det):
    cov = load_coverage(det)
    rows = []
    for idx, b in blind.items():
        for inst in b["instances"]:
            e = cov.get(idx, {}).get(inst["id"])
            rows.append({
                "idx": idx, "id": inst["id"], "size": inst.get("size", "small"),
                "kind": inst["kind"], "flags": inst.get("flags", []),
                "gallery": b.get("gallery_wall", False),
                "label": audit[idx]["label"], "source": audit[idx]["source"],
                "count": inst.get("count_est", 1) if inst["kind"] == "cluster" else 1,
                "cov_strict": covered_score(e, True),
                "cov_loose": covered_score(e, False),
            })
    res = {"n_instances": sum(r["count"] for r in rows), "by_threshold": {}}
    for t in THRESHOLDS:
        def rec(rs):
            tot = sum(r["count"] for r in rs)
            cv = sum(r["count"] for r in rs if r["cov_strict"] is not None and r["cov_strict"] >= t)
            return round(cv / tot, 4) if tot else None
        # headline: images with >=1 instance NOT covered at t
        img_dirty, img_art, img_dirty_strong, img_art_strong = 0, 0, 0, 0
        for idx, b in blind.items():
            insts = [r for r in rows if r["idx"] == idx]
            if not insts:
                continue
            img_art += 1
            dirty = any(r["cov_strict"] is None or r["cov_strict"] < t for r in insts)
            img_dirty += dirty
            if audit[idx]["label"] == "strong":
                img_art_strong += 1
                img_dirty_strong += dirty
        res["by_threshold"][t] = {
            "instance_recall": rec(rows),
            "instance_recall_tiny": rec([r for r in rows if r["size"] == "tiny"]),
            "instance_recall_small": rec([r for r in rows if r["size"] == "small"]),
            "instance_recall_med_large": rec([r for r in rows if r["size"] in ("medium", "large")]),
            "instance_recall_gallery": rec([r for r in rows if r["gallery"]]),
            "instance_recall_truncated": rec([r for r in rows if "truncated" in r["flags"]]),
            "any_art_left_rate": round(img_dirty / img_art, 4),
            "any_art_left_rate_strong": round(img_dirty_strong / img_art_strong, 4),
            "n_art_images": img_art, "n_art_images_strong": img_art_strong,
        }
    return res, rows


def shared_misses(rows_a, rows_b, t):
    key = lambda r: (r["idx"], r["id"])
    missed_a = {key(r) for r in rows_a if r["cov_strict"] is None or r["cov_strict"] < t}
    missed_b = {key(r) for r in rows_b if r["cov_strict"] is None or r["cov_strict"] < t}
    both = missed_a & missed_b
    info = []
    for idx, iid in sorted(both):
        inst = next(i for i in blind[idx]["instances"] if i["id"] == iid)
        info.append({"idx": idx, "id": iid, "size": inst.get("size"), "kind": inst["kind"],
                     "flags": inst.get("flags", []), "loc": inst["loc"][:60]})
    return {"n_missed_gdino": len(missed_a), "n_missed_owlv2": len(missed_b),
            "n_shared": len(both), "shared": info}


def precision_tables(det):
    f = os.path.join(BASE, f"precision_{det}.json")
    if not os.path.exists(f):
        return None
    J = json.load(open(f))
    kept = json.load(open(os.path.join(BASE, f"kept_vsheets_{det}.json")))
    id_by_idx = {int(k): v for k, v in
                 ((r["idx"], r["image_id"]) for r in
                  ({"idx": i, "image_id": audit[i]["image_id"]} for i in audit))}
    boxes = []
    for rec in J:
        idx = rec["idx"]
        kb = kept.get(id_by_idx.get(idx, ""), [])
        for bn, verdict in rec.get("boxes", {}).items():
            bi = int(bn[1:])
            if bi < len(kb):
                boxes.append({"idx": idx, "score": kb[bi]["score"], "verdict": verdict,
                              "label": audit[idx]["label"]})
    res = {"n_boxes_judged": len(boxes), "by_threshold": {}}
    from collections import Counter
    res["verdicts_all"] = dict(Counter(b["verdict"].split(":")[0] for b in boxes))
    res["collateral_detail"] = dict(Counter(b["verdict"] for b in boxes if b["verdict"].startswith("not_art")))
    for t in THRESHOLDS:
        sel = [b for b in boxes if b["score"] >= t and b["verdict"] != "unsure"]
        if not sel:
            continue
        on_art = sum(1 for b in sel if b["verdict"] in ("art", "group", "partial"))
        res["by_threshold"][t] = {
            "n_boxes": len(sel),
            "on_art_precision": round(on_art / len(sel), 4),
            "tight_art_frac": round(sum(1 for b in sel if b["verdict"] == "art") / len(sel), 4),
            "group_frac": round(sum(1 for b in sel if b["verdict"] == "group") / len(sel), 4),
            "not_art_frac": round(sum(1 for b in sel if b["verdict"].startswith("not_art")) / len(sel), 4),
        }
    res["missed_reported_mean"] = round(float(np.mean([r.get("missed", 0) for r in J])), 3)
    return res


def mask_area(det):
    P = json.load(open(os.path.join(BASE, f"proposals_{('gdino_tiny' if det=='gdino' else 'owlv2_base')}.json")))["proposals"]
    res = {}
    for t in [0.15, 0.20, 0.25, 0.30, 0.35, 0.40]:
        fracs = []
        for k, dets in P.items():
            m = np.zeros((100, 100), bool)
            for d in dets:
                if d["score"] < t:
                    continue
                x0, y0, x1, y1 = d["box"]
                x0, y0 = max(0, x0 - DILATE), max(0, y0 - DILATE)
                x1, y1 = min(1, x1 + DILATE), min(1, y1 + DILATE)
                m[int(y0 * 100):int(np.ceil(y1 * 100)), int(x0 * 100):int(np.ceil(x1 * 100))] = True
            fracs.append(m.mean())
        fracs = np.array(fracs)
        res[t] = {"mean_mask_frac": round(float(fracs.mean()), 4),
                  "median": round(float(np.median(fracs)), 4),
                  "p90": round(float(np.percentile(fracs, 90)), 4),
                  "over_half_masked_pct": round(float((fracs > 0.5).mean() * 100), 2)}
    return res


def main():
    out = {}
    rows = {}
    for det in DETS:
        rec, rws = recall_tables(det)
        rows[det] = rws
        out[f"{det}_recall"] = rec
        out[f"{det}_precision_sampled"] = precision_tables(det)
        out[f"{det}_mask_area"] = mask_area(det)
    for t in (0.20, 0.25, 0.30):
        out[f"shared_misses_t{t}"] = shared_misses(rows["gdino"], rows["owlv2"], t)
    json.dump(out, open(os.path.join(OUT, "detection_benchmark.json"), "w"), indent=1)
    for det in DETS:
        print(f"=== {det} ===")
        for t in (0.15, 0.20, 0.25, 0.30, 0.35):
            r = out[f"{det}_recall"]["by_threshold"][t]
            p = (out[f"{det}_precision_sampled"] or {}).get("by_threshold", {}).get(t, {})
            m = out[f"{det}_mask_area"].get(t, {})
            print(f" t={t}: recall={r['instance_recall']} tiny={r['instance_recall_tiny']} "
                  f"gallery={r['instance_recall_gallery']} anyLeft={r['any_art_left_rate']} "
                  f"anyLeftStrong={r['any_art_left_rate_strong']} | onArtPrec={p.get('on_art_precision')} "
                  f"notArt={p.get('not_art_frac')} | maskFrac={m.get('mean_mask_frac')}")
    print("shared misses @0.25:", out["shared_misses_t0.25"]["n_shared"])


if __name__ == "__main__":
    main()
