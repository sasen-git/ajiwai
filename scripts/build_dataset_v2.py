"""Phase 0.5a — enriched manifest + leakage-safe grouped split (v2).

Reads the frozen Phase 0 artifact (dataset/manifest.csv) and writes versioned outputs
to dataset/v2/ (never overwrites Phase 0):
  v2/manifest.csv       all 3,751 rows + new fields (see below) + new grouped split
  v2/split_audit.json   assertions, source x label x split tables, baseline metrics
  v2/split_audit.md     human-readable audit report

New fields:
  eligible_curation_classifier  representative AND bucket in {strong, weak}
  exclusion_reasons             semicolon list: people | duplicate_non_representative
  has_room_text                 caption or title non-empty
  has_art_text                  art_description non-empty
  has_physical_dimensions       False for ALL corpus images (pixel w/h is NOT physical size)
  metadata_source               MetaData.xlsx | {source}/final.jsonl
  canonical_article_url         scheme/query/fragment/www-stripped provenance URL
  split_group_id                connected component over dup-clusters + editorial article URLs
  split                         train/val/test assigned per component (greedy stratified)

Grouping (union-find):
  - union rows sharing a dup_cluster_id (all sources)
  - union ad/tdf/woi rows sharing a canonical article URL (editorial same-home grouping)
  - dup-cluster unions may connect rows across URLs and sources; source NEVER fragments a group
  - scrape rows group via dup clusters only (pin URLs are effectively unique)

Split assignment: components sorted by eligible-row count desc (seeded shuffle for ties),
greedily assigned to train/val/test (70/15/15) minimizing squared deviation of
(source x label) cell fractions over the eligible cohort. Deterministic under SEED.
"""
import os, csv, json, hashlib
from collections import defaultdict, Counter
from urllib.parse import urlsplit
import numpy as np

ADECO = "/home/sasenefrem/Art_Deco"
SRC = os.path.join(ADECO, "dataset", "manifest.csv")
OUT = os.path.join(ADECO, "dataset", "v2")
os.makedirs(OUT, exist_ok=True)
SEED = 42
FRACS = {"train": 0.70, "val": 0.15, "test": 0.15}
EDITORIAL = {"ad", "tdf", "woi"}

rows = list(csv.DictReader(open(SRC)))
n = len(rows)

# ---------- enrichment ----------
def canon_url(u):
    if not u: return ""
    s = urlsplit(u.strip())
    host = s.netloc.lower()
    if host.startswith("www."): host = host[4:]
    path = s.path.rstrip("/")
    return (host + path).lower()

for r in rows:
    is_rep = r["is_representative"] == "True"
    reasons = []
    if r["bucket"] == "people": reasons.append("people")
    if not is_rep: reasons.append("duplicate_non_representative")
    r["eligible_curation_classifier"] = str(is_rep and r["bucket"] in ("strong", "weak"))
    r["exclusion_reasons"] = ";".join(reasons)
    r["has_room_text"] = str(bool(r["caption"] or r["title"]))
    r["has_art_text"] = str(bool(r["art_description"]))
    r["has_physical_dimensions"] = "False"   # no source carries real-world artwork size
    r["metadata_source"] = "MetaData.xlsx" if r["source"] == "scrape" else f"{r['source']}/final.jsonl"
    r["canonical_article_url"] = canon_url(r["provenance_url"]) if r["source"] in EDITORIAL else ""

# ---------- union-find grouping ----------
parent = list(range(n))
def find(x):
    while parent[x] != x:
        parent[x] = parent[parent[x]]; x = parent[x]
    return x
def union(a, b):
    ra, rb = find(a), find(b)
    if ra != rb: parent[ra] = rb

by_cluster = defaultdict(list)
for i, r in enumerate(rows): by_cluster[r["dup_cluster_id"]].append(i)
for ids in by_cluster.values():
    for j in ids[1:]: union(ids[0], j)

by_url = defaultdict(list)
for i, r in enumerate(rows):
    if r["canonical_article_url"]: by_url[r["canonical_article_url"]].append(i)
for ids in by_url.values():
    for j in ids[1:]: union(ids[0], j)

comp_members = defaultdict(list)
for i in range(n): comp_members[find(i)].append(i)
comp_ids = {root: f"g{k:05d}" for k, root in enumerate(sorted(comp_members))}
for root, members in comp_members.items():
    for i in members: rows[i]["split_group_id"] = comp_ids[root]

# ---------- greedy stratified component assignment ----------
def assign_splits(seed):
    rng = np.random.RandomState(seed)
    comps = []
    for root, members in comp_members.items():
        elig = [i for i in members if rows[i]["eligible_curation_classifier"] == "True"]
        cells = Counter((rows[i]["source"], rows[i]["label"]) for i in elig)
        comps.append({"root": root, "members": members, "elig_n": len(elig), "cells": cells})
    # deterministic order: eligible-count desc, seeded shuffle breaks ties
    rng.shuffle(comps)
    comps.sort(key=lambda c: -c["elig_n"])
    cell_tot = Counter()
    for c in comps: cell_tot.update(c["cells"])
    counts = {s: Counter() for s in FRACS}
    assign = {}
    for c in comps:
        best, best_cost = None, None
        for s in FRACS:
            cost = 0.0
            for cell, tot in cell_tot.items():
                if tot == 0: continue
                add = c["cells"].get(cell, 0)
                for s2 in FRACS:
                    have = counts[s2][cell] + (add if s2 == s else 0)
                    dev = have / tot - FRACS[s2]
                    cost += dev * dev
            if best_cost is None or cost < best_cost - 1e-12:
                best, best_cost = s, cost
        assign[c["root"]] = best
        counts[best].update(c["cells"])
    return assign

assign1 = assign_splits(SEED)
assign2 = assign_splits(SEED)   # determinism check
deterministic = assign1 == assign2
for root, members in comp_members.items():
    for i in members: rows[i]["split"] = assign1[root]

# ---------- assertions ----------
reps = [r for r in rows if r["is_representative"] == "True"]
strong_reps = [r for r in reps if r["bucket"] == "strong"]
elig = [r for r in rows if r["eligible_curation_classifier"] == "True"]

def spans(keyfn, subset):
    d = defaultdict(set)
    for r in subset:
        k = keyfn(r)
        if k: d[k].add(r["split"])
    return [k for k, s in d.items() if len(s) > 1]

A = {}
A["rows_3751"] = (n == 3751)
A["unique_reps_3729"] = (len(reps) == 3729)
A["strong_reps_1968"] = (len(strong_reps) == 1968)
A["no_cluster_spans_splits"] = (len(spans(lambda r: r["dup_cluster_id"], rows)) == 0)
A["no_article_spans_splits"] = (len(spans(lambda r: r["canonical_article_url"], rows)) == 0)
A["no_component_spans_splits"] = (len(spans(lambda r: r["split_group_id"], rows)) == 0)
A["people_excluded_from_cohort"] = all(r["bucket"] != "people" for r in elig)
A["deterministic_under_seed"] = deterministic
assert all(A.values()), f"ASSERTION FAILURES: {[k for k,v in A.items() if not v]}"

# ---------- tables ----------
def table(subset, dims):
    t = Counter(tuple(r[d] for d in dims) for r in subset)
    return {" | ".join(k): v for k, v in sorted(t.items())}
src_lab_split_elig = table(elig, ["source", "label", "split"])
split_sizes = table(elig, ["split"])

# ---------- source-only baseline (eligible cohort, primary split) ----------
tr = [r for r in elig if r["split"] == "train"]
maj = {}
for s in {r["source"] for r in tr}:
    c = Counter(r["label"] for r in tr if r["source"] == s)
    maj[s] = c.most_common(1)[0][0]
def eval_baseline(split):
    sub = [r for r in elig if r["split"] == split]
    per, accs = {}, []
    for s in sorted({r["source"] for r in sub}):
        ss = [r for r in sub if r["source"] == s]
        acc = sum(maj[s] == r["label"] for r in ss) / len(ss)
        per[s] = {"n": len(ss), "acc": round(acc, 4), "majority_predicts": maj[s]}
        accs.append(acc)
    pooled = sum(maj[r["source"]] == r["label"] for r in sub) / len(sub)
    return {"pooled_acc": round(pooled, 4), "macro_acc": round(sum(accs) / len(accs), 4), "per_source": per}
baseline = {sp: eval_baseline(sp) for sp in ("val", "test")}

# ---------- LOSO diagnostic folds (defined by source; documented, derivable) ----------
loso = {}
for s in sorted({r["source"] for r in elig}):
    te = [r for r in elig if r["source"] == s]
    trn = [r for r in elig if r["source"] != s]
    loso[f"fold_holdout_{s}"] = {
        "test_source": s, "test_n": len(te), "train_n": len(trn),
        "test_label_dist": dict(Counter(r["label"] for r in te)),
    }

# ---------- component stats ----------
comp_sizes = Counter(len(m) for m in comp_members.values())
multi = [m for m in comp_members.values() if len(m) > 1]
multi_by_src = Counter(rows[m[0]]["source"] for m in multi)
audit = {
    "seed": SEED, "fracs": FRACS,
    "assertions": A,
    "counts": {
        "total_rows": n, "unique_representatives": len(reps),
        "strong_representatives": len(strong_reps),
        "eligible_curation_classifier": len(elig),
        "components": len(comp_members),
        "multi_row_components": len(multi),
        "component_size_distribution": {str(k): v for k, v in sorted(comp_sizes.items())},
        "largest_component_rows": max(comp_sizes),
        "multi_row_components_by_source_of_first_member": dict(multi_by_src),
    },
    "eligible_split_sizes": split_sizes,
    "eligible_source_label_split": src_lab_split_elig,
    "source_only_baseline": baseline,
    "loso_folds": loso,
    "notes": [
        "has_physical_dimensions=False for all 3751 corpus images; pixel width/height are NOT physical size.",
        "people (123) remain in manifest, excluded from curation cohort via eligible_curation_classifier.",
        "Only identifiable non-aesthetic rejection category at this time is 'people'; finer reject_reason "
        "taxonomy is deferred to the Phase 0.5 annotation pass.",
        "LOSO folds are defined by `source` on the eligible cohort and are derivable from the manifest.",
        "Counts preserved from frozen Phase 0 pHash ground truth (3751/3729/1968); aHash estimates obsolete.",
    ],
}
json.dump(audit, open(os.path.join(OUT, "split_audit.json"), "w"), indent=2)

# ---------- write v2 manifest ----------
COLS = ["filename","source","bucket","label","room_group","room","room_raw",
        "title","caption","tags","likes","artist","art_description",
        "profile","provenance_url","canonical_article_url","image_url","width","height",
        "has_room_text","has_art_text","has_physical_dimensions","metadata_source",
        "md5","dup_cluster_id","is_representative","dup_cross_bucket",
        "eligible_curation_classifier","exclusion_reasons","split_group_id","split","image_path"]
with open(os.path.join(OUT, "manifest.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=COLS, extrasaction="ignore")
    w.writeheader()
    for r in rows: w.writerow(r)

# ---------- markdown report ----------
md = ["# Split audit — dataset v2", "",
      f"Seed {SEED}; fractions {FRACS}. Source manifest: frozen Phase 0 `dataset/manifest.csv`.", "",
      "## Assertions", ""]
for k, v in A.items(): md.append(f"- {'PASS' if v else 'FAIL'} — {k}")
md += ["", "## Counts", "",
       f"- rows {n} | unique reps {len(reps)} | strong reps {len(strong_reps)} | eligible cohort {len(elig)}",
       f"- components {len(comp_members)} (multi-row {len(multi)}, largest {max(comp_sizes)} rows)",
       "", "## Eligible cohort: source x label x split", "",
       "| source | label | train | val | test |", "|---|---|---|---|---|"]
cell = defaultdict(dict)
for k, v in src_lab_split_elig.items():
    s, l, sp = k.split(" | "); cell[(s, l)][sp] = v
for (s, l), d in sorted(cell.items()):
    md.append(f"| {s} | {l} | {d.get('train',0)} | {d.get('val',0)} | {d.get('test',0)} |")
md += ["", "## Source-only baseline (majority label per source, fit on train)", ""]
for sp, b in baseline.items():
    md.append(f"**{sp}**: pooled acc {b['pooled_acc']}, macro acc {b['macro_acc']}")
    for s, d in b["per_source"].items():
        md.append(f"  - {s}: n={d['n']} acc={d['acc']} (predicts '{d['majority_predicts']}')")
md += ["", "The trained image classifier must beat this baseline pooled AND macro, and per-source.",
       "", "## LOSO diagnostic folds (eligible cohort)", ""]
for k, v in loso.items():
    md.append(f"- {k}: test n={v['test_n']} {v['test_label_dist']}, train n={v['train_n']}")
md += ["", "## Notes", ""] + [f"- {x}" for x in audit["notes"]]
open(os.path.join(OUT, "split_audit.md"), "w").write("\n".join(md) + "\n")

print(json.dumps({"assertions": A, "eligible_split_sizes": split_sizes,
                  "components": len(comp_members), "largest_component_rows": max(comp_sizes),
                  "baseline": baseline}, indent=2))
