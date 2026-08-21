"""Phase 0 — consolidate the four curated art-in-room sources into one training manifest.

Sources (each: strong=positive, weak+people=negative buckets):
  - Scrape_Images  (Pinterest scrape)      metadata: ../MetaData.xlsx  (key = Image ID = filename stem)
  - ad_art_rooms   (Architectural Digest)  metadata: _scrape/final.jsonl (key = filename)
  - tdf_art_rooms  (The Design Files)       "
  - woi_art_rooms  (World of Interiors)     "

Outputs (under Art_Deco/dataset/):
  manifest.csv        one row per image on disk, unified schema + dedupe flags + split
  summary.json        counts / distributions
  README.md           schema + provenance notes
Images are referenced by absolute path (not copied).

Dedupe: exact (md5) + near (aHash Hamming<=5) union-find clusters. One representative per
cluster (highest resolution). Split is assigned per-cluster so near-dupes never cross splits.
"""
import os, json, csv, hashlib, statistics
from collections import Counter, defaultdict
import numpy as np
from PIL import Image
import openpyxl

HOME = "/home/sasenefrem"
ADECO = os.path.join(HOME, "Art_Deco")
OUT = os.path.join(ADECO, "dataset")
os.makedirs(OUT, exist_ok=True)
Image.MAX_IMAGE_PIXELS = None
SEED = 42

# ---------- source layout ----------
ARTROOMS = {  # source -> base dir
    "ad": os.path.join(HOME, "ad_art_rooms"),
    "tdf": os.path.join(HOME, "tdf_art_rooms"),
    "woi": os.path.join(HOME, "woi_art_rooms"),
}
BUCKET_DIRS = {  # bucket -> subdir within an art_rooms base
    "strong": "images", "weak": "weak_art", "people": "excluded/people",
}
SCRAPE = os.path.join(ADECO, "Scrape_Images")
SCRAPE_BUCKETS = {"strong": "strong", "weak": "weak", "people": "people"}

# ---------- room normalization ----------
def norm_room(raw):
    if not raw: return "", "other"
    r = str(raw).strip().lower()
    if not r: return "", "other"
    if "bedroom" in r or r == "nursery" or "boudoir" in r: grp = "bedroom"
    elif "living" in r or "lounge" in r or "sitting" in r or "family room" in r: grp = "living_room"
    else: grp = "other"
    return r, grp

def blank(x):
    return "" if x is None else str(x).strip()

# ---------- load metadata ----------
def load_scrape_meta():
    wb = openpyxl.load_workbook(os.path.join(ADECO, "MetaData.xlsx"), read_only=True, data_only=True)
    ws = wb["Sheet1"]
    rows = list(ws.iter_rows(values_only=True))
    hdr = rows[0]; idx = {h: i for i, h in enumerate(hdr)}
    meta = {}
    for r in rows[1:]:
        iid = r[idx["Image ID"]]
        if iid is None: continue
        try: iid = int(iid)
        except: continue
        cand = {
            "title": blank(r[idx["Title"]]),
            "room_raw": blank(r[idx["Type"]]),
            "caption": blank(r[idx["Description"]]),
            "tags": blank(r[idx["Tags"]]),
            "likes": blank(r[idx["No of Likes"]]),
            "provenance_url": blank(r[idx["Pin Link"]]),
            "image_url": blank(r[idx["Image Link"]]),
            "profile": blank(r[idx["Profile Name"]]),
            "artist": "", "art_description": "",
        }
        # 25 dup IDs: keep the most complete row (most non-blank fields)
        if iid not in meta or sum(bool(v) for v in cand.values()) > sum(bool(v) for v in meta[iid].values()):
            meta[iid] = cand
    return meta

def load_artrooms_meta(base):
    rows = [json.loads(l) for l in open(os.path.join(base, "_scrape", "final.jsonl"))]
    m = {}
    for r in rows:
        fn = r.get("filename")
        if not fn: continue
        m[fn] = {
            "title": blank(r.get("title")),
            "room_raw": blank(r.get("room")),
            "caption": blank(r.get("caption_clean") or r.get("caption")),
            "tags": "",
            "likes": "",
            "provenance_url": blank(r.get("url")),
            "image_url": blank(r.get("img_url")),
            "profile": blank(r.get("photographer")),
            "artist": blank(r.get("artist")),
            "art_description": blank(r.get("art_description")),
        }
    return m

# ---------- collect image records ----------
def md5(p):
    h = hashlib.md5()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""): h.update(chunk)
    return h.hexdigest()

# pHash (DCT-II on 32x32 grayscale, low-freq 8x8, threshold by median excluding DC).
# Far more discriminative than aHash for near-identical interior photos -> no false megaclusters.
_PN = 32
_DCT = np.cos(np.pi / _PN * (np.arange(_PN) + 0.5)[None, :] * np.arange(_PN)[:, None]).astype(np.float32)
def phash_bits(im):
    g = im.convert("L").resize((_PN, _PN))
    M = np.asarray(g, dtype=np.float32)
    D = _DCT @ M @ _DCT.T
    low = D[:8, :8].flatten()
    med = np.median(low[1:])  # exclude DC term
    return low > med          # 64 bits

records = []
scrape_meta = load_scrape_meta()
ar_meta = {s: load_artrooms_meta(b) for s, b in ARTROOMS.items()}

def add(source, bucket, path, meta):
    try:
        with Image.open(path) as im:
            w, h = im.size; bits = phash_bits(im)
    except Exception as e:
        print("  ! skip (unreadable):", path, e); return
    room_raw = meta.get("room_raw", "") if meta else ""
    room, room_grp = norm_room(room_raw)
    rec = {
        "filename": os.path.basename(path), "source": source, "bucket": bucket,
        "label": "strong" if bucket == "strong" else "reject",
        "image_path": path, "room": room, "room_group": room_grp, "room_raw": room_raw,
        "title": "", "caption": "", "tags": "", "likes": "", "artist": "",
        "art_description": "", "provenance_url": "", "image_url": "", "profile": "",
        "width": w, "height": h, "has_metadata": bool(meta),
        "md5": md5(path), "_bits": bits,
    }
    if meta:
        for k in ("title","caption","tags","likes","artist","art_description","provenance_url","image_url","profile"):
            rec[k] = meta.get(k, "")
    records.append(rec)

# Scrape (key by numeric stem)
for bucket, sub in SCRAPE_BUCKETS.items():
    d = os.path.join(SCRAPE, sub)
    for f in sorted(os.listdir(d)):
        if not f.lower().endswith((".jpg", ".jpeg", ".png")): continue
        stem = os.path.splitext(f)[0]
        m = scrape_meta.get(int(stem)) if stem.isdigit() else None
        add("scrape", bucket, os.path.join(d, f), m)

# art_rooms (key by filename)
for source, base in ARTROOMS.items():
    for bucket, sub in BUCKET_DIRS.items():
        d = os.path.join(base, sub)
        if not os.path.isdir(d): continue
        for f in sorted(os.listdir(d)):
            if not f.lower().endswith((".jpg", ".jpeg", ".png")): continue
            add(source, bucket, os.path.join(d, f), ar_meta[source].get(f))

n = len(records)
print(f"collected {n} image records")

# ---------- dedupe: exact md5 + near aHash<=5, union-find ----------
parent = list(range(n))
def find(x):
    while parent[x] != x:
        parent[x] = parent[parent[x]]; x = parent[x]
    return x
def union(a, b):
    ra, rb = find(a), find(b)
    if ra != rb: parent[ra] = rb

# exact
by_md5 = defaultdict(list)
for i, r in enumerate(records): by_md5[r["md5"]].append(i)
for ids in by_md5.values():
    for j in ids[1:]: union(ids[0], j)

# near via packed pHash bits + popcount (strict threshold; pHash won't chain)
NEAR = 6
bits = np.array([r["_bits"] for r in records], dtype=bool)
packed = np.packbits(bits, axis=1)  # (n,8) uint8
POP = np.array([bin(x).count("1") for x in range(256)], dtype=np.uint8)
for i in range(n):
    xor = np.bitwise_xor(packed[i], packed)      # (n,8)
    ham = POP[xor].sum(axis=1)                    # (n,)
    for j in np.where(ham <= NEAR)[0]:
        if j != i: union(i, int(j))

clusters = defaultdict(list)
for i in range(n): clusters[find(i)].append(i)
cluster_ids = {root: k for k, root in enumerate(sorted(clusters))}

# representative = prefer strong>weak>people (so cross-bucket true-dupes keep the strong label),
# then highest resolution (w*h). Cross-bucket clusters are flagged for review either way.
_BPRI = {"strong": 2, "weak": 1, "people": 0}
for root, members in clusters.items():
    rep = max(members, key=lambda i: (_BPRI[records[i]["bucket"]], records[i]["width"] * records[i]["height"]))
    buckets_in = set(records[i]["bucket"] for i in members)
    for i in members:
        records[i]["dup_cluster_id"] = cluster_ids[root]
        records[i]["is_representative"] = (i == rep)
        records[i]["dup_cross_bucket"] = (len(buckets_in) > 1)

n_clusters = len(clusters)
n_reps = sum(1 for r in records if r["is_representative"])
n_crossbucket = len(set(records[i]["dup_cluster_id"] for i in range(n) if records[i]["dup_cross_bucket"]))
print(f"dedupe: {n} images -> {n_clusters} clusters ({n - n_clusters} duplicates removed as non-reps); "
      f"{n_crossbucket} clusters span >1 bucket (label conflicts to review)")

# ---------- leakage-safe split: assign per cluster, stratified by (bucket) over representatives ----------
rng = np.random.RandomState(SEED)
# cluster-level bucket = representative's bucket
clus_bucket = {}
for root, members in clusters.items():
    rep = [i for i in members if records[i]["is_representative"]][0]
    clus_bucket[cluster_ids[root]] = records[rep]["bucket"]
by_bucket = defaultdict(list)
for cid, b in clus_bucket.items(): by_bucket[b].append(cid)
split_of = {}
for b, cids in by_bucket.items():
    cids = sorted(cids); rng.shuffle(cids)
    ntot = len(cids); ntest = int(round(ntot * 0.15)); nval = int(round(ntot * 0.15))
    for k, cid in enumerate(cids):
        split_of[cid] = "test" if k < ntest else ("val" if k < ntest + nval else "train")
for r in records:
    r["split"] = split_of[r["dup_cluster_id"]]

# ---------- write manifest ----------
COLS = ["filename","source","bucket","label","room_group","room","room_raw",
        "title","caption","tags","likes","artist","art_description",
        "profile","provenance_url","image_url","width","height","has_metadata",
        "md5","dup_cluster_id","is_representative","dup_cross_bucket","split","image_path"]
with open(os.path.join(OUT, "manifest.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=COLS, extrasaction="ignore")
    w.writeheader()
    for r in records: w.writerow(r)

# ---------- summary ----------
reps = [r for r in records if r["is_representative"]]
def dist(items, key): return dict(Counter(x[key] for x in items).most_common())
ws = [r["width"] for r in records]; hs = [r["height"] for r in records]
summary = {
    "total_images_on_disk": n,
    "unique_after_dedupe": n_clusters,
    "duplicates_removed": n - n_clusters,
    "cross_bucket_dup_clusters": n_crossbucket,
    "by_bucket_all": dist(records, "bucket"),
    "by_bucket_unique": dist(reps, "bucket"),
    "by_source_unique": dist(reps, "source"),
    "by_label_unique": dist(reps, "label"),
    "room_group_unique": dist(reps, "room_group"),
    "split_unique_by_bucket": {b: dist([r for r in reps if r["bucket"] == b], "split") for b in ["strong","weak","people"]},
    "metadata_coverage": f"{sum(r['has_metadata'] for r in records)}/{n}",
    "resolution_median": f"{int(statistics.median(ws))}x{int(statistics.median(hs))}",
    "min_side_lt_640": sum(1 for r in records if min(r["width"], r["height"]) < 640),
}
json.dump(summary, open(os.path.join(OUT, "summary.json"), "w"), indent=2)
print(json.dumps(summary, indent=2))
