"""Look at a raw sheet: mode, alpha range, and a preview on flat green (shows real transparency).

    python scripts/art/inspect_sheet.py geese
"""
import sys
from pathlib import Path
from PIL import Image

SRC = Path(__file__).parent.parent.parent / "assets" / "_tower_src"
for key in sys.argv[1:]:
    im = Image.open(SRC / (key + ".png"))
    print(key, im.size, im.mode, end=" ")
    if im.mode == "RGBA":
        a = im.getchannel("A")
        hist = a.histogram()
        total = im.size[0] * im.size[1]
        print("alpha min/max", a.getextrema(), "clear %.1f%% solid %.1f%%" % (100 * hist[0] / total, 100 * hist[255] / total))
        bg = Image.new("RGBA", im.size, (40, 200, 90, 255))
        bg.alpha_composite(im)
        bg.convert("RGB").resize((im.size[0] // 2, im.size[1] // 2)).save(SRC / (key + ".preview.jpg"), quality=85)
    else:
        print("(no alpha)")
