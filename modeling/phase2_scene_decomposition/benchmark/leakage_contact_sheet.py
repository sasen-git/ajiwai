"""One compact contact sheet for the room_context_v1 blind-set validation.

~24 tiles chosen from reports/leakage_room_context_v1.json:
  all strict-leak rooms (worst misses), top patch-suppression rooms,
  gallery walls, tiny-art rooms, wallpaper/mural rooms, typical successes.
Overlays the ACTUAL disabled SigLIP patches (red fill), retained detector
boxes (green), and leaking-instance regions (orange, dashed label).
"""
import csv, json, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

BASE = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/benchmark"
OUT = "/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/contact_sheets"
VERSION = sys.argv[1] if len(sys.argv) > 1 else "room_context_v1_3"
CACHE = os.path.join(BASE, "patchmask_cache" if VERSION == "room_context_v1"
                     else f"patchmask_cache_{VERSION.split('_v')[-1]}")
Image.MAX_IMAGE_PIXELS = None
TILE_W, TILE_H, CAP_H = 560, 400, 46

gold = {b["idx"]: b for b in json.load(open(os.path.join(BASE, "blind_gold_100.json")))}
rows = {int(r["idx"]): r for r in csv.DictReader(open(os.path.join(BASE, "blind_subset.csv")))}
rep = json.load(open("/home/sasenefrem/Art_Deco/modeling/phase2_scene_decomposition/"
                     f"reports/leakage_{VERSION}.json"))
insts = rep["per_instance"]
cache = {i: json.load(open(os.path.join(CACHE, f"{i:03d}.json"))) for i in gold}


def pick():
    chosen, tags = [], {}

    def add(idx, tag):
        if idx not in chosen and len(chosen) < 26:
            chosen.append(idx)
            tags[idx] = tag

    worst = sorted(rep["rooms_material"]["dirty_rooms"],
                   key=lambda d: -max((i.get("visible_patch_equiv") or 999)
                                      for i in insts if i["idx"] == d["idx"] and i["leak_material"]))
    for d in worst:
        add(d["idx"], "LEAK " + "/".join(d["reasons"])[:28])
    by_supp = sorted(gold, key=lambda i: -cache[i]["disabled_fraction"])
    for i in by_supp[:4]:
        add(i, f"high suppression {cache[i]['disabled_fraction']:.0%}")
    gal = [i for i in gold if gold[i].get("gallery_wall")]
    gal.sort(key=lambda i: -len(gold[i]["instances"]))
    for i in gal[:3]:
        add(i, "gallery wall")
    for i in (36, 308, 342):
        if i in gold:
            add(i, "wallpaper/mural/pattern")
    tiny_rooms = sorted({x["idx"] for x in insts if x["size"] == "tiny"},
                        key=lambda i: -sum(1 for x in insts if x["idx"] == i and x["size"] == "tiny"))
    for i in tiny_rooms[:2]:
        add(i, "tiny art")
    clean = [i for i in sorted(gold) if gold[i]["instances"]
             and not any(x["idx"] == i and x["leak_strict"] for x in insts)]
    # prefer multi-artwork clean rooms: they show suppression actually working
    clean.sort(key=lambda i: -len(gold[i]["instances"]))
    for i in clean[:5]:
        add(i, "success, gallery wall" if gold[i].get("gallery_wall") else "typical success")
    return chosen[:26], tags


def tile(idx, tag, font, font_s):
    c = cache[idx]
    img = Image.open(rows[idx]["image_path"]).convert("RGB")
    img.thumbnail((TILE_W, TILE_H))
    W, H = img.size
    gh, gw = c["grid"]
    dis = np.zeros(gh * gw, bool)
    dis[c["disabled_patches"]] = True
    dis = dis.reshape(gh, gw)
    ov = img.convert("RGBA")
    red = Image.new("RGBA", ov.size, (0, 0, 0, 0))
    dr = ImageDraw.Draw(red)
    for i in range(gh):
        for j in range(gw):
            if dis[i, j]:
                dr.rectangle([j / gw * W, i / gh * H, (j + 1) / gw * W, (i + 1) / gh * H],
                             fill=(255, 40, 40, 110), outline=(255, 0, 0, 160))
    ov = Image.alpha_composite(ov, red).convert("RGB")
    dr = ImageDraw.Draw(ov)
    for b in c["retained_boxes"]:
        x0, y0, x1, y1 = b["box"]
        dr.rectangle([x0 * W, y0 * H, x1 * W, y1 * H], outline=(40, 220, 40), width=2)
    for x in insts:
        if x["idx"] == idx and x["leak_strict"] and x.get("region_box"):
            x0, y0, x1, y1 = x["region_box"]
            col = (255, 60, 0) if x["leak_material"] else (255, 200, 60)
            dr.rectangle([x0 * W, y0 * H, x1 * W, y1 * H], outline=col, width=3)
            dr.text((x0 * W + 3, y0 * H + 2),
                    f"{x['id']} {x.get('visible_patch_equiv', '?')}pe", fill=col, font=font_s)
    out = Image.new("RGB", (TILE_W, TILE_H + CAP_H), (18, 18, 18))
    out.paste(ov, ((TILE_W - W) // 2, (TILE_H - H) // 2))
    d2 = ImageDraw.Draw(out)
    nlk = sum(1 for x in insts if x["idx"] == idx and x["leak_material"])
    nart = len(gold[idx]["instances"])
    d2.text((6, TILE_H + 4), f"idx {idx}  {tag}", fill=(255, 230, 120), font=font)
    d2.text((6, TILE_H + 24), f"{nart} art | {len(c['retained_boxes'])} boxes | "
            f"{c['disabled_fraction']:.1%} patches off | {nlk} material leak",
            fill=(200, 200, 200), font=font_s)
    return out


def main():
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 17)
    font_s = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
    chosen, tags = pick()
    cols = 4
    rws = (len(chosen) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * TILE_W, rws * (TILE_H + CAP_H)), (10, 10, 10))
    for n, idx in enumerate(chosen):
        sheet.paste(tile(idx, tags[idx], font, font_s),
                    ((n % cols) * TILE_W, (n // cols) * (TILE_H + CAP_H)))
    p = os.path.join(OUT, f"leakage_{VERSION}.jpg")
    sheet.save(p, "JPEG", quality=88)
    print(len(chosen), "tiles ->", p)
    for idx in chosen:
        print(f"  idx {idx}: {tags[idx]}")


if __name__ == "__main__":
    main()
