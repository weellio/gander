"""Cut the raw Tower sheets (assets/_tower_src/*.png) into what the dashboard loads.

    python scripts/art/slice_tower_art.py

Writes:
  assets/tower_rooms.webp      opaque atlas: 8 rooms (600x400) + 2 halls (1200x400)
  assets/tower_sprites.webp    alpha atlas: geese, roofs, parts, the works (the server room)
  assets/tower_backdrop.webp   the far skyline
  web/src/lib/tower-atlas.js   where each piece sits in its atlas

AI sheets do not sit on an exact grid, so alpha sheets are cut by what is actually
there: blobs of non-transparent pixels are found, each is handed to the grid cell
its middle falls in, and a cell's piece is the box around all of its blobs. A sheet
that is missing is skipped (the view draws a plain stand-in for a missing piece).
"""
import hashlib
import json
from collections import deque
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).parent.parent.parent
SRC = ROOT / "assets" / "_tower_src"
OUT = ROOT / "assets"
JS = ROOT / "web" / "src" / "lib" / "tower-atlas.js"

ROOM_W, ROOM_H = 600, 400
ROOM_SHEETS = {
    "rooms_a": ["workshop", "library", "lab", "boiler"],
    "rooms_b": ["radio", "drafting", "clockworks", "greenhouse"],
}
HALLS = ["control", "common"]
GEESE = ["idle", "walk", "type", "read", "think", "lever", "spyglass", "tube", "test", "panic", "cheer", "sleep"]
PARTS = ["roof_gable", "roof_tank", "roof_dome", "chimney", "stilts", "crane", "balcony", "sign", "antenna", "flag", "airship", "lamp"]
ROOFS = ["gable", "flat", "barrel"]


def load(key):
    p = SRC / (key + ".png")
    return Image.open(p) if p.exists() else None


def key_out_background(im, tol=38):
    """A sheet that came back opaque: flood the background colour in from the border."""
    im = im.convert("RGBA")
    w, h = im.size
    px = im.load()
    bg = px[2, 2][:3]
    seen = bytearray(w * h)
    q = deque()
    for x in range(w):
        q.append((x, 0)); q.append((x, h - 1))
    for y in range(h):
        q.append((0, y)); q.append((w - 1, y))
    while q:
        x, y = q.popleft()
        if x < 0 or y < 0 or x >= w or y >= h or seen[y * w + x]:
            continue
        r, g, b, _ = px[x, y]
        if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > tol:
            continue
        seen[y * w + x] = 1
        px[x, y] = (r, g, b, 0)
        q.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    return im


def with_alpha(im):
    if im.mode != "RGBA":
        return key_out_background(im)
    a = im.getchannel("A")
    if a.getextrema()[0] > 200:      # RGBA but fully opaque
        return key_out_background(im)
    return im


def blobs(im, scale=4, grow=3, floor=40):
    """Boxes around connected non-transparent areas (small bits near a body merge into it)."""
    w, h = im.size
    a = im.getchannel("A").resize((w // scale, h // scale), Image.BILINEAR).point(lambda v: 255 if v > floor else 0)
    a = a.filter(ImageFilter.MaxFilter(grow))
    sw, sh = a.size
    data = a.tobytes()
    seen = bytearray(sw * sh)
    out = []
    for start in range(sw * sh):
        if not data[start] or seen[start]:
            continue
        x0 = x1 = start % sw
        y0 = y1 = start // sw
        n = 0
        q = deque([start])
        seen[start] = 1
        while q:
            i = q.popleft()
            x, y = i % sw, i // sw
            n += 1
            x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
            for j in (i - 1 if x else -1, i + 1 if x < sw - 1 else -1, i - sw if y else -1, i + sw if y < sh - 1 else -1):
                if j >= 0 and data[j] and not seen[j]:
                    seen[j] = 1
                    q.append(j)
        if n >= 12:
            out.append((x0 * scale, y0 * scale, (x1 + 1) * scale, (y1 + 1) * scale))
    return out


def tight(im, box):
    """Shrink a box to the real alpha edge inside it."""
    crop = im.crop(box)
    bb = crop.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
    if not bb:
        return box
    return (box[0] + bb[0], box[1] + bb[1], box[0] + bb[2], box[1] + bb[3])


def cut_grid(im, cols, rows, names, **kw):
    """name -> cropped RGBA piece, one per grid cell, from the blobs that fall in it."""
    w, h = im.size
    cw, ch = w / cols, h / rows
    cells = {}
    for b in blobs(im, **kw):
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        k = min(rows - 1, int(cy // ch)) * cols + min(cols - 1, int(cx // cw))
        c = cells.get(k)
        cells[k] = b if not c else (min(c[0], b[0]), min(c[1], b[1]), max(c[2], b[2]), max(c[3], b[3]))
    out = {}
    for k, name in enumerate(names):
        if k not in cells:
            print("  ! nothing found in cell", k, name)
            continue
        box = tight(im, (max(0, cells[k][0]), max(0, cells[k][1]), min(w, cells[k][2]), min(h, cells[k][3])))
        out[name] = im.crop(box)
    return out


def pack(pieces, width=2048, pad=3):
    """Shelf-pack name -> image into one atlas; returns (atlas, rects)."""
    order = sorted(pieces.items(), key=lambda kv: -kv[1].size[1])
    x = y = shelf = 0
    rects = {}
    for name, im in order:
        w, h = im.size
        if x + w + pad > width:
            x = 0; y += shelf + pad; shelf = 0
        rects[name] = [x, y, w, h]
        x += w + pad
        shelf = max(shelf, h)
    atlas = Image.new("RGBA", (width, y + shelf), (0, 0, 0, 0))
    for name, im in order:
        atlas.paste(im, tuple(rects[name][:2]))
    return atlas, rects


def scaled(im, factor):
    return im.resize((max(1, round(im.size[0] * factor)), max(1, round(im.size[1] * factor))), Image.LANCZOS)


def main():
    atlas_js = {"rooms": {}, "halls": {}, "sprites": {}, "backdrop": None}

    # ── rooms + halls: opaque, exact halves ───────────────────────────────────
    sheet = Image.new("RGB", (ROOM_W * 4, ROOM_H * 3), (20, 14, 10))
    for si, (key, names) in enumerate(ROOM_SHEETS.items()):
        im = load(key)
        if im is None:
            print("missing", key); continue
        im = im.convert("RGB")
        w, h = im.size
        for i, name in enumerate(names):
            cx, cy = i % 2, i // 2
            crop = im.crop((cx * w // 2, cy * h // 2, (cx + 1) * w // 2, (cy + 1) * h // 2)).resize((ROOM_W, ROOM_H), Image.LANCZOS)
            px, py = (si * 2 + cx) * ROOM_W, cy * ROOM_H
            sheet.paste(crop, (px, py))
            atlas_js["rooms"][name] = [px, py, ROOM_W, ROOM_H]
    im = load("halls")
    if im is None:
        print("missing halls")
    else:
        im = im.convert("RGB")
        w, h = im.size
        for i, name in enumerate(HALLS):
            crop = im.crop((0, i * h // 2, w, (i + 1) * h // 2)).resize((ROOM_W * 2, ROOM_H), Image.LANCZOS)
            px, py = i * ROOM_W * 2, ROOM_H * 2
            sheet.paste(crop, (px, py))
            atlas_js["halls"][name] = [px, py, ROOM_W * 2, ROOM_H]
    sheet.save(OUT / "tower_rooms.webp", quality=80, method=6)
    print("tower_rooms.webp", sheet.size, (OUT / "tower_rooms.webp").stat().st_size // 1024, "KB")

    # ── sprites: geese, roofs, parts ──────────────────────────────────────────
    pieces = {}
    im = load("geese")
    if im is not None:
        got = cut_grid(with_alpha(im), 4, 3, GEESE)
        tallest = max(p.size[1] for p in got.values())
        for name, p in got.items():
            pieces["goose_" + name] = scaled(p, 210 / tallest)
    else:
        print("missing geese")
    im = load("roofs")
    if im is not None:
        got = cut_grid(with_alpha(im), 1, 3, ROOFS, scale=2, grow=1)
        for name, p in got.items():
            pieces["roof_" + name] = scaled(p, 1000 / p.size[0])
    else:
        print("missing roofs")
    im = load("parts")
    if im is not None:
        got = cut_grid(with_alpha(im), 4, 3, PARTS)
        for name, p in got.items():
            pieces["part_" + name] = scaled(p, 0.7)
    else:
        print("missing parts")
    im = load("works")
    if im is not None:
        got = cut_grid(with_alpha(im), 1, 1, ["works"], scale=2, grow=5)
        for name, p in got.items():
            pieces[name] = scaled(p, 1100 / p.size[0])
    else:
        print("missing works")
    if pieces:
        atlas, rects = pack(pieces)
        atlas.save(OUT / "tower_sprites.webp", quality=88, method=6)
        atlas_js["sprites"] = rects
        print("tower_sprites.webp", atlas.size, (OUT / "tower_sprites.webp").stat().st_size // 1024, "KB", len(rects), "pieces")

    im = load("backdrop")
    if im is not None:
        im = im.convert("RGB")
        im.save(OUT / "tower_backdrop.webp", quality=80, method=6)
        atlas_js["backdrop"] = list(im.size)
        print("tower_backdrop.webp", im.size, (OUT / "tower_backdrop.webp").stat().st_size // 1024, "KB")
    else:
        print("missing backdrop")

    # painted surfaces for the parts built in code, and the middle-distance skyline
    im = load("ground")
    if im is not None:
        im = im.convert("RGB")
        side = min(im.size)
        im = im.crop(((im.width - side) // 2, (im.height - side) // 2, (im.width + side) // 2, (im.height + side) // 2)).resize((1024, 1024), Image.LANCZOS)
        im.save(OUT / "tower_ground.webp", quality=86, method=6)
        print("tower_ground.webp", im.size, (OUT / "tower_ground.webp").stat().st_size // 1024, "KB")
    im = load("materials")
    if im is not None:
        im = im.convert("RGB").resize((1536, 1024), Image.LANCZOS)
        im.save(OUT / "tower_mats.webp", quality=88, method=6)
        print("tower_mats.webp", im.size, (OUT / "tower_mats.webp").stat().st_size // 1024, "KB")
    im = load("metals")
    if im is not None:
        im = im.convert("RGB").resize((1536, 1024), Image.LANCZOS)
        im.save(OUT / "tower_metals.webp", quality=88, method=6)
        print("tower_metals.webp", im.size, (OUT / "tower_metals.webp").stat().st_size // 1024, "KB")
    im = load("skyline")
    if im is not None:
        im = with_alpha(im)
        box = im.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
        if box:
            im = im.crop((0, box[1], im.width, box[3]))
        im = im.resize((2048, round(im.height * 2048 / im.width)), Image.LANCZOS)
        im.save(OUT / "tower_skyline.webp", quality=84, method=6)
        print("tower_skyline.webp", im.size, (OUT / "tower_skyline.webp").stat().st_size // 1024, "KB")

    # a short fingerprint of the three sheets: the page asks for them as ...webp?v=<this>, so a
    # browser that cached an older sheet cannot draw it with these newer cut positions
    h = hashlib.sha1()
    for f in ("tower_rooms.webp", "tower_sprites.webp", "tower_backdrop.webp", "tower_ground.webp", "tower_mats.webp", "tower_metals.webp", "tower_skyline.webp") + tuple(sorted(q.name for q in OUT.glob("tower_*.glb"))):
        if (OUT / f).exists():
            h.update((OUT / f).read_bytes())
    atlas_js["v"] = h.hexdigest()[:10]
    JS.write_text(
        "// Generated by scripts/art/slice_tower_art.py from the Tower art sheets. Do not edit by hand:\n"
        "// re-run the script. Each entry is [x, y, w, h] in its atlas (rooms + halls in\n"
        "// /art/tower_rooms.webp, sprites in /art/tower_sprites.webp).\n"
        "export const ATLAS = " + json.dumps(atlas_js, indent=1) + ";\n", encoding="utf-8")
    print("wrote", JS)


if __name__ == "__main__":
    main()
