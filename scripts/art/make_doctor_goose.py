"""Dr. Goose: the forward-facing goose from the people sheet with a monocle and a
stethoscope drawn on in the same chunky pixel style, background keyed out.

Run:  python scripts/art/make_doctor_goose.py
Out:  assets/doctor_goose.png (served by the bridge at /art/doctor_goose.png)

Coordinates are pixels inside the 150 x 190 'roy idle' slice (see sprites.js);
measured on a 10 px grid render, so do not "tidy" them.
"""
from collections import deque
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
SHEET = ROOT / 'assets' / 'people_sprite_1.png'
OUT = ROOT / 'assets' / 'doctor_goose.png'
RECT = (2150, 515, 150, 190)        # roy idle

INK = (28, 26, 30, 255)
GOLD = (214, 166, 52, 255)
GOLD_DARK = (150, 106, 24, 255)
GLASS = (190, 225, 245, 55)
GLINT = (255, 255, 255, 230)
TUBE = (52, 58, 70, 255)
TUBE_HI = (98, 108, 124, 255)
STEEL = (196, 204, 214, 255)
STEEL_DARK = (110, 118, 130, 255)


def key_background(img):
    """Flood from the border through paper-white pixels, making them clear."""
    w, h = img.size
    px = img.load()
    seen = set()
    q = deque([(x, 0) for x in range(w)] + [(x, h - 1) for x in range(w)] + [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)])
    while q:
        x, y = q.popleft()
        if (x, y) in seen or not (0 <= x < w and 0 <= y < h):
            continue
        seen.add((x, y))
        r, g, b, a = px[x, y]
        if min(r, g, b) < 196 or max(r, g, b) - min(r, g, b) > 40:
            continue
        px[x, y] = (0, 0, 0, 0)
        q.extend([(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)])


def thick_line(d, pts, fill, width):
    d.line(pts, fill=fill, width=width, joint='curve')


def main():
    sheet = Image.open(SHEET).convert('RGBA')
    x, y, w, h = RECT
    g = sheet.crop((x, y, x + w, y + h))
    key_background(g)

    over = Image.new('RGBA', g.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(over)

    # stethoscope: worn round the neck. The loop is hidden behind the head,
    # so only the two ends show, falling from the shoulders down the chest.
    thick_line(d, [(62, 99), (57, 108), (54, 120), (55, 132)], TUBE, 4)       # left end (ear tips)
    thick_line(d, [(110, 99), (116, 107), (119, 116), (120, 123)], TUBE, 4)   # right end to the chest piece
    thick_line(d, [(61, 101), (57, 110)], TUBE_HI, 1)
    thick_line(d, [(111, 101), (116, 109)], TUBE_HI, 1)
    d.rectangle([52, 131, 58, 136], fill=STEEL, outline=INK)                   # ear tips
    d.ellipse([113, 122, 127, 136], fill=STEEL, outline=INK, width=2)          # chest piece
    d.ellipse([117, 126, 123, 132], fill=STEEL_DARK)
    d.point([(116, 125), (117, 124)], fill=GLINT)

    # monocle on the right eye, chain down to the collar
    cx, cy, r = 101, 78, 10
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GLASS)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=INK, width=1)
    d.ellipse([cx - r + 1, cy - r + 1, cx + r - 1, cy + r - 1], outline=GOLD, width=2)
    d.arc([cx - r + 1, cy - r + 1, cx + r - 1, cy + r - 1], 200, 290, fill=GOLD_DARK, width=1)
    d.line([(cx - 5, cy - 6), (cx - 2, cy - 8)], fill=GLINT, width=2)          # glint
    chain = [(109, 86), (110, 89), (111, 92), (111, 95), (110, 98), (109, 101)]
    for i, (px_, py_) in enumerate(chain):
        d.rectangle([px_, py_, px_ + 1, py_ + 1], fill=GOLD if i % 2 == 0 else GOLD_DARK)

    out = Image.alpha_composite(g, over)
    out.save(OUT)
    print('wrote', OUT, out.size)


if __name__ == '__main__':
    main()
