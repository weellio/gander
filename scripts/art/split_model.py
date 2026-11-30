"""Cut a generated 3D model into named moving parts, and make it small enough for the web.
Run inside Blender, with no window:

    blender --background --factory-startup --python scripts/art/split_model.py -- in.glb out.glb spec.json

spec.json:
    { "triangles": 12000, "texture": 1024,
      "parts": [ { "name": "legL", "box": [x0, x1, y0, y1, z0, z1], "pivot": [x, y, z] }, ... ] }
    (a part may give "boxes": [[...], [...]] in place of "box": it is then everything inside any of them.
     "extra": [[...]] adds boxes the part also takes WITHOUT removing them from the body: an overlap,
     so that no gap opens at the joint when the part turns)

Boxes and pivots are fractions (0..1) of the model's own bounding box, in the viewer's axes
(scripts/art/model_viewer.html): x to the right, y up, z toward the viewer. Everything inside a box
becomes that part, with its origin at the pivot so the page can turn it. What is left is "body".
It uses the processor only, never the graphics card.
"""
import json
import sys

import bmesh
import bpy
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
src, dst = args[0], args[1]
spec = json.load(open(args[2], encoding="utf-8")) if len(args) > 2 else {}
tris = int(spec.get("triangles", 14000))
tex = int(spec.get("texture", 1024))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
bpy.ops.object.select_all(action="DESELECT")
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
ob.data.calc_loop_triangles()
have = len(ob.data.loop_triangles)
if have > tris:
    mod = ob.modifiers.new("cut", "DECIMATE")
    mod.ratio = tris / have
    bpy.ops.object.modifier_apply(modifier=mod.name)
for im in bpy.data.images:
    w, h = im.size
    if max(w, h) > tex:
        k = tex / max(w, h)
        im.scale(max(1, round(w * k)), max(1, round(h * k)))

vs = [v.co for v in ob.data.vertices]
lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
size = hi - lo


def to_blender(x, y, z):
    """viewer fractions -> a point in Blender's axes (viewer z runs against Blender y)"""
    return Vector((lo.x + size.x * x, lo.y + size.y * (1 - z), lo.z + size.z * y))


def planes(box):
    """the six faces of a viewer-space box as (axis, value) pairs in Blender's axes: (lows, highs)"""
    x0, x1, y0, y1, z0, z1 = box
    a, b = to_blender(x0, y0, z1), to_blender(x1, y1, z0)
    return [(0, a.x, x0 > 0), (1, a.y, z1 < 1), (2, a.z, y0 > 0)], [(0, b.x, x1 < 1), (1, b.y, z0 > 0), (2, b.z, y1 < 1)]


def bisect(bm, axis, value, clear_inner=False, clear_outer=False):
    no = Vector((0, 0, 0)); no[axis] = 1
    co = Vector((0, 0, 0)); co[axis] = value
    r = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no, clear_inner=clear_inner, clear_outer=clear_outer)
    if clear_inner or clear_outer:
        edges = [e for e in r["geom_cut"] if isinstance(e, bmesh.types.BMEdge)]
        try:
            bmesh.ops.triangle_fill(bm, edges=edges, use_beauty=True)
        except Exception:
            pass


def boxes_of(part):
    return part["boxes"] if "boxes" in part else [part["box"]]


made = []
for part in spec.get("parts", []):
    pivot = to_blender(*part["pivot"])
    whole = bmesh.new()
    for box in boxes_of(part) + part.get("extra", []):
        lows, highs = planes(box)
        bm = bmesh.new(); bm.from_mesh(ob.data)
        for axis, value, real in lows:
            if real:
                bisect(bm, axis, value, clear_inner=True)
        for axis, value, real in highs:
            if real:
                bisect(bm, axis, value, clear_outer=True)
        tmp = bpy.data.meshes.new("tmp")
        bm.to_mesh(tmp); bm.free()
        whole.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    me = bpy.data.meshes.new(part["name"])
    bmesh.ops.translate(whole, verts=whole.verts[:], vec=-pivot)
    whole.to_mesh(me); whole.free()
    for m in ob.data.materials:
        me.materials.append(m)
    o = bpy.data.objects.new(part["name"], me)
    o.location = pivot
    bpy.context.scene.collection.objects.link(o)
    made.append((part["name"], len(me.polygons)))

# the body: what no box took
if spec.get("parts"):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    for part in spec["parts"]:
        for box in boxes_of(part):
            lows, highs = planes(box)
            for axis, value, real in lows + highs:
                if real:
                    bisect(bm, axis, value)
            mn = Vector([v if real else -1e9 for _, v, real in lows])
            mx = Vector([v if real else 1e9 for _, v, real in highs])
            dead = [f for f in bm.faces if all(mn[k] - 1e-6 <= f.calc_center_median()[k] <= mx[k] + 1e-6 for k in range(3))]
            bmesh.ops.delete(bm, geom=dead, context="FACES")
    bm.to_mesh(ob.data); bm.free()
ob.name = "body"
ob.data.name = "body"
print(f"MODEL {src}: {have} triangles in, body {len(ob.data.polygons)} faces, parts {made}, size {tuple(round(v, 3) for v in size)}")
bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_image_format="JPEG", export_jpeg_quality=82,
                          export_apply=True, export_animations=False, export_cameras=False, export_lights=False)
