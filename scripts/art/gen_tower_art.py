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

MODEL_STYLE = (
    " Style: a hand-painted collectible miniature, the same world as a ramshackle steampunk shanty "
    "diorama: weathered teal and rust-orange painted wood, riveted copper and brass, rich detail, "
    "crisp edges. Soft even studio light from all sides, no cast shadow, no ground, no background "
    "objects, no smoke, no steam, no people, no text, no letters, no numbers, no watermark."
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
    "works": (
        "A single sprite on a fully transparent background, real alpha PNG, landscape 3:2. One wide, low "
        "steampunk engine works and machine shop building, seen flat from the front, filling almost the "
        "full image width, with a perfectly flat straight bottom edge that sits on the ground. Two "
        "storeys of riveted iron plate, weathered teal and rust-orange painted wood and corrugated tin. "
        "Along the ground floor: a wide open roller door in the middle showing a dark machine hall with "
        "big brass flywheels, belts and a row of humming engine cabinets with small glowing lamps, and "
        "tall arched factory windows glowing warm amber on both sides. On the upper floor a row of "
        "small square windows. On the roof: a saw-tooth factory roof line, three tall brick and iron "
        "smokestacks of different heights with open tops and no smoke, a round riveted boiler tank, "
        "brass pipes and a big gear wheel. A blank brass plate above the door. Nothing else in the "
        "picture, no ground, no sky, no smoke, no steam."
    ) + STYLE,
    # ── reference pictures for the 3D models (one object each, turned into a mesh afterwards) ──
    "train": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. One small narrow-gauge steampunk steam locomotive "
        "toy with a short flatbed tender coupled directly behind it as one piece: round riveted copper "
        "boiler with brass bands, a tall flared smokestack, a brass dome, a small rust-orange and teal "
        "painted wooden cab, a round brass headlamp, a cowcatcher, six spoked brass wheels with "
        "connecting rods, and on the tender two wooden crates and a brass canister strapped down. The "
        "whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "robot": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. One small wind-up tin robot standing upright: a "
        "boxy riveted copper body with a round pressure gauge on its chest, a square rust-orange head "
        "with two round amber glass eyes and a short brass antenna, a big brass wind-up key on its "
        "back, short jointed arms hanging at its sides, two short sturdy legs with flat feet standing "
        "apart. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "cart": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. One small steam-powered delivery wagon with no "
        "driver and no horse: a weathered teal painted wooden wagon bed on four large spoked brass "
        "wheels, a small upright copper boiler with a short smokestack at the back, brass pipes, a "
        "brass lantern at the front, and wooden crates and sacks stacked on the bed. The whole object "
        "is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "goose": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One white goose character standing upright in a calm neutral pose, like a collectible "
        "figurine: a plump white feathered body, both wings folded flat and tight against its "
        "sides, a long white neck held straight up, its head level and facing forward with an "
        "orange beak and small dark eyes, small brass aviator goggles pushed up on its forehead. "
        "Its two orange legs are long, straight and clearly visible below the body, standing "
        "apart, with flat webbed feet. It wears nothing else and holds nothing. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "wheel": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One single spoked wagon wheel standing upright on its rim: twelve wooden spokes, a "
        "riveted brass tyre and a round brass hub with a centre cap. Nothing else: no axle, no "
        "vehicle. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "train_body": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One small narrow-gauge steampunk steam locomotive toy with a short flatbed tender joined "
        "behind it as one piece, with all of its wheels taken off: there are no wheels, no axles "
        "and no connecting rods anywhere, only the flat underside of its iron frame. It has a "
        "round riveted copper boiler with brass bands, a tall flared smokestack, a brass dome, a "
        "small rust-orange and teal painted wooden cab, a round brass headlamp and a cowcatcher, "
        "and on the tender two wooden crates and a brass canister strapped down. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "cart_body": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One small steam-powered delivery wagon with all of its wheels taken off: there are no "
        "wheels and no axles anywhere, only the flat underside of its frame. A weathered teal "
        "painted wooden wagon bed with brass corner straps, a small upright copper boiler with a "
        "short smokestack at the back, brass pipes, a brass lantern at the front, a small wooden "
        "driver bench, and wooden crates and sacks stacked on the bed. No driver, no horse. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "console": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One small steampunk clerk's writing console: a sturdy little wooden desk on four legs "
        "with a brass mechanical typewriter on top, round ivory keys, rows of small brass number "
        "wheels, and behind the keys an upright brass frame holding a blank dark slate panel. A "
        "brass oil lamp is fixed to one corner. No chair. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "bench": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One small steampunk laboratory bench: a sturdy little wooden table on four legs, and on "
        "top of it three round glass flasks of glowing green liquid held in a brass rack, a small "
        "brass burner, a coiled copper tube and a glass funnel. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "lever": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One big floor-mounted railway signal lever: a heavy riveted iron base plate with a "
        "notched brass quadrant, and one tall straight brass lever standing upright out of it "
        "with a round red knob on top and a small grip latch. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "horn": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One brass speaking trumpet on a stand: a large flared brass gramophone-style horn "
        "pointing sideways and slightly up, fixed on top of a tall thin copper pole with a round "
        "weighted iron foot, with a small leather bellows under the horn. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "lamp": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One old street gas lamp post: a tall thin fluted cast iron post on a square riveted "
        "base, a short ladder bar near the top, and a glass lantern with a brass cap and a warm "
        "lit flame inside. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "engine": (
        "A single object centred on a plain pure white background, square 1:1, seen in a three-quarter "
        "view from the front left and slightly above. "
        "One small stationary steam engine on a riveted iron bed plate: a horizontal copper "
        "boiler cylinder with brass bands, a short smokestack, a brass pressure gauge, a piston "
        "housing, and pipes with a red valve wheel. It has no flywheel and no gear wheels. The whole object is fully in frame with a margin around it." + MODEL_STYLE
    ),
    "metals": (
        "A texture swatch sheet, landscape 3:2. Exactly six square material textures in a grid of three "
        "columns and two rows. Every swatch is exactly the same size and fills its cell completely, edge "
        "to edge, with only a thin black line between cells. Each swatch is a flat surface seen "
        "straight on, evenly lit, with no objects and no perspective. Top row, left to right: warm "
        "hammered brass plate with small rivets; aged copper plate with patches of green verdigris; "
        "dark cast iron with a fine pitted grain and no rust. Bottom row, left to right: worn brown "
        "leather with stitching along one edge; old cream canvas cloth; white feathers lying flat and "
        "overlapping like the side of a goose. Hand-painted miniature diorama look, crisp edges, rich "
        "detail. No text, no letters, no numbers, no watermark."
    ),
    # ── painted surfaces for the parts built in code ──
    "ground": (
        "A seamless tileable texture, square 1:1, seen exactly from straight above, filling the whole "
        "image edge to edge: old worn cobblestones of uneven sizes set close together in rough rows, "
        "warm grey and brown stones with darker mortar and a little moss and soot between them. Hand-"
        "painted miniature diorama look, crisp edges, rich detail, flat soft even light, no shadows "
        "from objects, no perspective, no horizon, no objects, no puddles, no text, no watermark."
    ),
    "materials": (
        "A texture swatch sheet, landscape 3:2. Exactly six square material textures in a grid of three "
        "columns and two rows. Every swatch is exactly the same size and fills its cell completely, edge "
        "to edge, with only a thin black line between cells. Each swatch is a flat surface seen "
        "straight on, evenly lit, with no objects and no perspective. Top row, left to right: "
        "weathered dark brown timber planks running left to right with iron nails; riveted dark iron "
        "plate with rows of rivets and a little rust; old red-brown brick wall. Bottom row, left to "
        "right: rough grey stone block wall with soot; rust-orange corrugated tin sheet with vertical "
        "ridges; peeling teal painted wooden boards running top to bottom. Hand-painted miniature "
        "diorama look, crisp edges, rich detail. No text, no letters, no numbers, no watermark."
    ),
    "skyline": (
        "A wide sprite on a fully transparent background, real alpha PNG, landscape 3:2. One continuous "
        "row of distant steampunk shanty buildings that runs across the full image width with no gaps: "
        "stacked ramshackle houses on stilts, towers, water tanks, chimneys, cranes, gantries and iron "
        "bridges between them, seen flat from the front. The row has a perfectly flat straight bottom "
        "edge at the bottom of the image and its rooftops reach between half and three quarters of the "
        "image height with an uneven outline. Everything above the rooftops is fully transparent. "
        "Painted as a hazy middle-distance layer: muted desaturated blue-grey and dusty teal, low "
        "contrast, soft detail, a few small dim warm windows. Hand-painted miniature diorama look. No "
        "ground, no sky, no clouds, no smoke, no people, no text, no letters, no watermark."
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
