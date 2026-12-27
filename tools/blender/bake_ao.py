"""Bakes ambient occlusion for the hall into assets/ao.jpg.

    python tools/blender/bake_ao.py

Reads assets/alley.glb and reuses its lightmap UVs, so run it again whenever
build_assets.py has rebuilt the alley. Takes a minute or two on four cores.
"""
import bpy  # must come first: it puts Blender's own modules on the path
import addon_utils
import json
import os

import numpy as np

OUT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "assets"))
SIZE, SAMPLES, REACH = 2048, 24, 0.45

bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable("cycles", default_set=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, "alley.glb"))
hall = next(o for o in bpy.context.scene.objects if o.type == "MESH")
hall.data.uv_layers.active = hall.data.uv_layers[1]
img = bpy.data.images.new("ao", SIZE, SIZE, float_buffer=True, is_data=True)
for m in hall.data.materials:
    n = m.node_tree.nodes.new("ShaderNodeTexImage")
    n.image = img
    m.node_tree.nodes.active = n
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples, scene.cycles.device = SAMPLES, "CPU"
scene.world = scene.world or bpy.data.worlds.new("w")
scene.world.light_settings.distance = REACH
bpy.ops.object.select_all(action="DESELECT")
hall.select_set(True)
bpy.context.view_layer.objects.active = hall
bpy.ops.object.bake(type="AO", margin=8)
px = np.empty(SIZE * SIZE * 4, np.float32)
img.pixels.foreach_get(px)
a = px.reshape(SIZE, SIZE, 4)[..., 0]
print("AO mean %.3f  min %.3f" % (a[a > 0].mean(), a[a > 0].min()))
for _ in range(2):  # few samples plus a light blur is far quicker than many samples
    a = (a + np.roll(a, 1, 0) + np.roll(a, -1, 0) + np.roll(a, 1, 1) + np.roll(a, -1, 1)) / 5
a = a.reshape(SIZE // 2, 2, SIZE // 2, 2).mean(axis=(1, 3))
half = SIZE // 2
out = bpy.data.images.new("ao_out", half, half, is_data=True)
out.pixels.foreach_set(np.dstack([a, a, a, np.ones_like(a)]).astype(np.float32).ravel())
out.filepath_raw, out.file_format = os.path.join(OUT, "ao.jpg"), "JPEG"
out.save(quality=88)
p = os.path.join(OUT, "assets.json")
info = json.load(open(p))
info["bytes"]["ao.jpg"] = os.path.getsize(os.path.join(OUT, "ao.jpg"))
json.dump(info, open(p, "w"), indent=2)
print("ao.jpg", info["bytes"]["ao.jpg"], "bytes")
