"""Make a generated 3D model small enough for the web. Run inside Blender, with no window:

    blender --background --factory-startup --python scripts/art/shrink_model.py -- in.glb out.glb [triangles] [texture_px]

It joins the meshes, cuts the triangle count (default 14000), shrinks every texture (default 1024 px)
and writes one .glb with JPEG textures. It uses the processor only, never the graphics card.
"""
import sys

import bpy

args = sys.argv[sys.argv.index("--") + 1:]
src, dst = args[0], args[1]
tris = int(args[2]) if len(args) > 2 else 14000
tex = int(args[3]) if len(args) > 3 else 1024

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
ob.data.calc_loop_triangles()
have = len(ob.data.loop_triangles)
if have > tris:
    mod = ob.modifiers.new("cut", "DECIMATE")
    mod.ratio = tris / have
    bpy.ops.object.modifier_apply(modifier=mod.name)
    ob.data.calc_loop_triangles()
for im in bpy.data.images:
    w, h = im.size
    if max(w, h) > tex:
        k = tex / max(w, h)
        im.scale(max(1, round(w * k)), max(1, round(h * k)))
d = ob.dimensions
print(f"MODEL {src}: {have} -> {len(ob.data.loop_triangles)} triangles, size x={d.x:.2f} y={d.y:.2f} z={d.z:.2f}")
bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_image_format="JPEG", export_jpeg_quality=82,
                          export_apply=True, export_animations=False, export_cameras=False, export_lights=False)
