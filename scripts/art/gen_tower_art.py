"""Generate the Tower view's art through ChatGPT in a browser (a local driver script that is not in this repo).

    python scripts/art/gen_tower_art.py            # every sheet that is missing
    python scripts/art/gen_tower_art.py rooms_a    # one sheet (overwrites)

Raw sheets land in assets/_tower_src/ (git-ignored). slice_tower_art.py cuts them
into the small .webp files the dashboard loads from /art/.
About 3 minutes a sheet; a Chrome window is open while it runs.
"""
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
OUT = ROOT / "assets" / "_tower_src"
DRIVER = HERE / "chatgpt_art.cjs"
NODE_PATH = os.environ.get("GANDER_ART_NODE_PATH", "")   # where playwright is installed for the driver

STYLE = (
    " Style: hand-painted miniature diorama of a ramshackle steampunk shanty, weathered teal and "
    "rust-orange painted wood and corrugated tin, brass pipes, warm glowing lamps, rich detail, "
    "crisp edges, soft even lighting. Strict flat front orthographic elevation, no perspective, "
    "no vanishing point. No people, no animals, no text, no letters, no numbers, no watermark."
)

ROOM_RULES = (
    "Each room is seen straight from the front with the front wall removed, the back wall parallel "
    "to the picture. Every room has a wooden plank floor as a flat horizontal strip across the "
    "bottom, and the middle of the floor is empty so a character can stand there. Furniture sits "
    "against the back wall and in the corners. All lamps lit, cozy warm interior light."
)

GRID4 = (
    "A sprite sheet image, landscape 3:2. Exactly four dollhouse cross-section rooms in a two by two "
    "grid. Every room is exactly the same size and fills its quarter of the image completely, edge "
    "to edge, separated only by a thin dark timber beam. "
)

PROMPTS = {
    "rooms_a": GRID4 + ROOM_RULES + (
        " Top left: an inventor's workshop with a workbench, hanging tools, gears and a small brass "
        "computer terminal. Top right: a library with tall bookshelves, a rolling ladder and a reading "
        "lamp. Bottom left: a laboratory with bubbling glassware, a tesla coil and a test bench with "
        "gauges. Bottom right: a boiler and engine room with a big riveted boiler, pipes, valves and "
        "pressure gauges."
    ) + STYLE,
    "rooms_b": GRID4 + ROOM_RULES + (
        " Top left: a radio and telegraph room with a large radio set, dials, headphones on a hook and "
        "wall maps. Top right: a drafting room with a tilted drafting table, blueprints pinned to the "
        "wall and rolled plans. Bottom left: a clockworks room with huge brass gears and the back of a "
        "giant round clock face as a window. Bottom right: an attic greenhouse with potted plants, a "
        "hanging hammock, a round window and a skylight."
    ) + STYLE,
    "halls": (
        "A sprite sheet image, landscape 3:2. Exactly two very wide dollhouse cross-section rooms "
        "stacked one above the other. Each room is exactly half the image height and the full image "
        "width, filling its half completely edge to edge, separated only by a thin dark timber beam. "
    ) + ROOM_RULES + (
        " Top: a control room with a long brass control console, a wall of gauges and pneumatic tubes, "
        "a large desk and a brass telescope by a window. Bottom: a cozy common room and mail office "
        "with a front door on the far left, mail pigeonholes, a pot-belly stove, a notice board and a "
        "long counter."
    ) + STYLE,
    "roofs": (
        "A sprite sheet on a fully transparent background, real alpha PNG, landscape 3:2. Exactly "
        "three very wide roof pieces stacked one above the other with clear empty space between them, "
        "none touching, each spanning almost the full image width, each with a perfectly flat straight "
        "bottom edge. Top: a long gabled corrugated tin roof with two dormers and a crooked stovepipe. "
        "Middle: a flat tar roof with a round wooden water tank on legs, a rooftop vent and a laundry "
        "line. Bottom: a long curved copper barrel roof with skylights and a weather vane."
    ) + STYLE,
    "parts": (
        "A sprite sheet on a fully transparent background, real alpha PNG, landscape 3:2. Twelve "
        "separate objects in a grid of four columns and three rows, evenly spaced, none touching, each "
        "fully inside its cell, all seen flat from the front. Row one: a small gabled corrugated tin "
        "roof with a flat bottom edge, a small flat roof with a round wooden water tank, a small brass "
        "observatory dome roof, a tall brick chimney stack with a tin cap. Row two: a wide timber "
        "stilt foundation platform with cross braces, a small construction crane with a hanging hook, "
        "a wrought iron balcony with flower boxes, a blank hanging wooden signboard on an iron bracket. "
        "Row three: a radio antenna mast with wires, a small flag on a pole, a small patched airship "
        "with a gondola, an iron street lamp post."
    ) + STYLE,
    "geese": (
        "A sprite sheet on a fully transparent background, real alpha PNG, landscape 3:2. Twelve poses "
        "of the same cartoon goose character in a grid of four columns and three rows, evenly spaced, "
        "none touching, each fully inside its cell, full body, all the same size, feet on the same "
        "baseline within each row, side view facing right. The goose is white with an orange beak and "
        "orange feet, wears brass steampunk goggles pushed up on its head and a small brown leather "
        "apron. Row one: standing idle, walking mid step, typing on a small brass typewriter terminal "
        "on a stand, reading an open book. Row two: thinking with a wing on its chin and a small "
        "glowing light bulb above, pulling a big brass lever, looking through a brass spyglass, "
        "speaking into a brass speaking tube horn. Row three: holding up a test tube and a clipboard, "
        "panicking with wings up and feathers flying, cheering with a wing raised holding a small "
        "flag, asleep sitting down wearing a nightcap. Style: hand-painted miniature figurine look that "
        "matches a ramshackle steampunk diorama, crisp clean edges, soft even lighting. No text, no "
        "letters, no numbers, no ground, no shadows on the background."
    ),
    "backdrop": (
        "A wide background painting, landscape 3:2: a hazy distant skyline of tall ramshackle "
        "steampunk shanty towers and stacked houses on stilts, in soft misty layers, with cranes, water "
        "tanks, chimneys and a few tiny airships far away. The lower fifth of the picture is a flat "
        "cobbled ground strip with low fences and crates, seen straight on. Muted desaturated "
        "teal-grey palette, overcast even light, low contrast, no strong sun, no lit windows, so it "
        "can be tinted for day or night. Painterly miniature diorama look. No people, no text, no "
        "letters, no watermark."
    ),
}


def run(key):
    OUT.mkdir(parents=True, exist_ok=True)
    out = OUT / (key + ".png")
    pf = OUT / (key + ".prompt.txt")
    pf.write_text(PROMPTS[key], encoding="utf-8")
    env = dict(os.environ, **({"NODE_PATH": NODE_PATH} if NODE_PATH else {}))
    for attempt in (1, 2):
        t0 = time.time()
        p = subprocess.run(["node", str(DRIVER), "gen", "@" + str(pf), str(out)], env=env,
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        tail = (p.stdout or "").strip().splitlines()[-3:]
        print(f"[{key}] try {attempt} exit {p.returncode} in {time.time() - t0:.0f}s :: {' | '.join(tail)}", flush=True)
        if p.returncode == 0 and out.exists():
            return True
        if p.returncode == 3:
            print("LOGIN_REQUIRED: ChatGPT is signed out in the art profile", flush=True)
            return False
        time.sleep(20)
    return False


def main():
    keys = sys.argv[1:] or [k for k in PROMPTS if not (OUT / (k + ".png")).exists()]
    ok = 0
    for k in keys:
        if k not in PROMPTS:
            print("unknown sheet:", k)
            continue
        ok += 1 if run(k) else 0
    print(f"done: {ok}/{len(keys)} sheets", flush=True)


if __name__ == "__main__":
    main()
