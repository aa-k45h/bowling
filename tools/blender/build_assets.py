"""Builds every 3D asset for the game with Blender (tested with bpy 5.3.1).

    python tools/blender/build_assets.py [--quick]

Writes assets/alley.glb (static hall), assets/props.glb (Pin, Ball, Sweep) and
assets/lightmap.jpg (Cycles bake of the hall's lighting), plus assets/assets.json
with the bake's brightness scale and the file sizes for the loading bar.

Units are metres. Blender is Z-up and lanes run along +Y with the foul line at
y=0; the glTF exporter turns that into Y-up with lanes running along -Z.
"""
import json
import math
import os
import sys

import bpy  # must come first: it puts Blender's own modules on the path
import addon_utils
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "..", "assets"))
QUICK = "--quick" in sys.argv
LM_SIZE = 1024 if QUICK else 2048
LM_SAMPLES = 24 if QUICK else 72      # the denoiser does the rest

IN = 0.0254
LANE_W = 41.5 * IN
GUTTER_W = 9.25 * IN
LANE_END = 19.16          # end of the pin deck
PITCH = 1.76              # lane centre to lane centre
HALF = LANE_W / 2
OUTER = HALF + GUTTER_W
HALL_X = 4.75
BACK_Y = -7.0
MASK_Y = 17.62
MASK_Z = 0.80
CEIL = 3.5
PIT_Y = 20.1
LANES = range(-2, 3)

addon_utils.enable("cycles", default_set=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable("cycles", default_set=True)
scene = bpy.context.scene
rng = np.random.default_rng(7)


def lin(hex_):
    c = [int(hex_[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c) + (1,)


# ---------------------------------------------------------------- materials
MATS = {}


def mat(name, color="#ffffff", rough=0.6, metal=0.0, emit=0.0, image=None):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = lin(color)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit:
        bsdf.inputs["Emission Color"].default_value = lin(color)
        bsdf.inputs["Emission Strength"].default_value = emit
    if image:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = image
        nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
    MATS[name] = m
    return m


def image_from(name, arr):
    """arr: float RGB, already sRGB encoded, row 0 at the bottom."""
    h, w, _ = arr.shape
    img = bpy.data.images.new(name, w, h)
    img.pixels.foreach_set(np.dstack([arr, np.ones((h, w))]).astype(np.float32).ravel())
    img.pack()
    return img


def smooth_noise(h, w, ch, cw):
    """Value noise with ch x cw cells, bilinear with smoothstep."""
    g = rng.random((ch + 1, cw + 1))
    y, x = np.linspace(0, ch, h, endpoint=False), np.linspace(0, cw, w, endpoint=False)
    yi, xi = y.astype(int), x.astype(int)
    fy, fx = y - yi, x - xi
    fy, fx = (fy * fy * (3 - 2 * fy))[:, None], (fx * fx * (3 - 2 * fx))[None]
    a, b = g[yi][:, xi], g[yi][:, xi + 1]
    c, d = g[yi + 1][:, xi], g[yi + 1][:, xi + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def wood_texture():
    """39 boards across, like a real lane: maple, then pine, then maple again."""
    w, h = 39 * 26, 2048
    img = np.zeros((h, w, 3))
    maple, pine = np.array([0.87, 0.68, 0.45]), np.array([0.82, 0.59, 0.34])
    grain = 0.6 * smooth_noise(h, w, 26, 340) + 0.4 * smooth_noise(h, w, 90, 500)
    for b in range(39):
        xs = slice(b * 26, (b + 1) * 26)
        edge = 0
        y = -int(rng.integers(0, 200))
        while y < h:
            n = int(rng.integers(170, 420))
            a, z = max(y, 0), min(y + n, h)
            mid = (a + z) / 2 / h
            base = pine if 0.24 < mid < 0.86 else maple
            tone = 1 + rng.normal(0, 0.045)
            warm = np.array([1, 1 + rng.normal(0, 0.012), 1 + rng.normal(0, 0.03)])
            img[a:z, xs] = base * tone * warm
            if z < h:
                img[z - 1:z, xs] *= 0.72
            y += n
        img[:, b * 26 + edge] *= 0.80
    img *= (0.90 + 0.18 * grain)[..., None]
    return image_from("wood", np.clip(img, 0, 1))


def marble_texture():
    """Greyscale swirl for the ball; the game tints it per player."""
    h, w = 512, 1024
    v, u = np.meshgrid(np.linspace(0, math.pi, h), np.linspace(0, 2 * math.pi, w, endpoint=False), indexing="ij")
    p = np.stack([np.sin(v) * np.cos(u), np.sin(v) * np.sin(u), np.cos(v)])
    warp = p.copy()
    for k in range(4):
        q = warp[[1, 2, 0]] * (1.7 * 1.6 ** k) + rng.random(3)[:, None, None] * 6
        warp = warp + np.sin(q) * 0.55 / 1.35 ** k
    s = 0.5 + 0.5 * np.sin(5 * warp[0] + 3 * warp[1])
    s = 0.34 + 0.66 * np.clip(s, 0, 1) ** 1.6
    return image_from("marble", np.dstack([s, s, s]))


WOOD = mat("wood", rough=0.25, image=wood_texture())
CREAM, TEAL, DEEP = mat("cream", "#f3e6c8"), mat("teal", "#1f9d97"), mat("deepteal", "#0f5f62")
RED, YELLOW, WHITE = mat("red", "#d2292d"), mat("yellow", "#f4b731"), mat("white", "#f6f3ea")
WALNUT, DARK, GUTTER = mat("walnut", "#6d3f22"), mat("dark", "#1d1a1b"), mat("gutter", "#5b5a5c", 0.35)
CARPET, CHROME = mat("carpet", "#8a1f2b"), mat("chrome", "#c9ccd0", 0.15)
LAMP = mat("glow_lamp", "#fff0d2", emit=17.0)
PINLAMP = mat("glow_pins", "#fff8ea", emit=22.0)
PORTHOLE = mat("glow_porthole", "#ffd58a", emit=4.0)

# ---------------------------------------------------------------- mesh helpers
hall_objs = []


def mesh(name, verts, faces, material, uvs=None, smooth=False, hall=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.materials.append(material)
    uv = me.uv_layers.new(name="UVMap")
    if uvs:
        for loop in me.loops:
            uv.data[loop.index].uv = uvs[loop.vertex_index]
    if smooth:
        me.shade_smooth()
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    if hall:
        hall_objs.append(ob)
    return ob


def box(x0, x1, y0, y1, z0, z1, material, skip="", hall=True, name="box"):
    """Axis-aligned box. skip lists faces nobody can see: x X y Y z Z."""
    v = [(x, y, z) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
    f = {"z": (0, 2, 3, 1), "Z": (4, 5, 7, 6), "y": (0, 1, 5, 4), "Y": (2, 6, 7, 3), "x": (0, 4, 6, 2), "X": (1, 3, 7, 5)}
    return mesh(name, v, [q for k, q in f.items() if k not in skip], material, hall=hall)


def floor(x0, x1, y0, y1, z, material, uvs=None):
    return mesh("floor", [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], [(0, 1, 2, 3)], material, uvs)


def wall_shape(pts, y, material):
    """Flat polygon on the masking wall, facing the bowler. pts: (x, z), counter-clockwise."""
    return mesh("mural", [(x, y, z) for x, z in pts], [tuple(range(len(pts)))], material)


def side_shape(pts, x, material):
    """Flat polygon on a side wall, facing the room. pts: (y, z)."""
    s = -1 if x > 0 else 1
    ob = mesh("mural", [(x, y, z) for y, z in pts], [tuple(range(len(pts)))], material)
    if ob.data.polygons[0].normal.x * s < 0:
        ob.data.flip_normals()
    return ob


def disc(cx, cz, r, n=40, a0=0.0):
    return [(cx + r * math.cos(a0 + 2 * math.pi * i / n), cz + r * math.sin(a0 + 2 * math.pi * i / n)) for i in range(n)]


def starburst(cx, cz, r, spikes=8, inner=0.13, squash=0.62):
    """Atomic-age star: long and short spikes alternate."""
    pts = []
    for i in range(spikes * 2):
        a = math.pi / 2 + math.pi * i / spikes
        rr = r * inner if i % 2 else (r if i % 4 == 0 else r * squash)
        pts.append((cx + rr * math.cos(a), cz + rr * math.sin(a)))
    return pts


def star_mesh(pts, centre, place, material):
    """Concave star as a fan so triangulation is always clean."""
    n = len(pts)
    all_ = [centre] + pts
    return place(all_, [(0, i + 1, (i + 1) % n + 1) for i in range(n)], material)


def wall_star(cx, cz, r, y, material, **k):
    return star_mesh(starburst(cx, cz, r, **k), (cx, cz), lambda p, f, m: mesh("star", [(x, y, z) for x, z in p], f, m), material)


# ---------------------------------------------------------------- pin (USBC profile)
PIN = [(0, 2.031), (0.75, 2.828), (2.25, 3.906), (3.375, 4.510), (4.5, 4.766), (5.875, 4.563), (7.25, 3.703),
       (8.625, 2.472), (9.375, 1.965), (10, 1.797), (10.875, 1.870), (11.75, 2.094), (12.625, 2.406), (13.5, 2.547)]


def pin_radius(h):
    """Radius (in) at height h (in), cubic through the regulation points; the crown is a circle arc."""
    if h > 13.5:
        r = 1.2735
        k = (h - 13.5) / 1.5
        return r * math.sqrt(max(0, 1 - k ** 2))
    hs, ds = zip(*PIN)
    i = max(0, min(len(hs) - 2, int(np.searchsorted(hs, h, side="right")) - 1))
    slope = lambda j: 0 if j == len(hs) - 1 else (ds[min(j + 1, len(hs) - 1)] - ds[max(j - 1, 0)]) / (hs[min(j + 1, len(hs) - 1)] - hs[max(j - 1, 0)])
    dx = hs[i + 1] - hs[i]
    t = (h - hs[i]) / dx
    m0, m1 = slope(i) * dx, slope(i + 1) * dx
    d = ((2 * t ** 3 - 3 * t ** 2 + 1) * ds[i] + (t ** 3 - 2 * t ** 2 + t) * m0 + (-2 * t ** 3 + 3 * t ** 2) * ds[i + 1] + (t ** 3 - t ** 2) * m1)
    return d / 2


def build_pin():
    stripes = [(9.15, 9.75), (10.35, 10.95)]
    hs = sorted({0, 0.35, 0.75, 1.5, 2.25, 3, 3.75, 4.5, 5.25, 6, 6.75, 7.5, 8.2, 8.7, *sum(map(list, stripes), []),
                 10.05, 11.4, 12, 12.6, 13.1, 13.5, 13.9, 14.25, 14.55, 14.8, 14.94})
    seg = 28
    verts, faces, idx = [], [], []
    for h in hs:
        for s in range(seg):
            a = 2 * math.pi * s / seg
            r = pin_radius(h) * IN
            verts.append((r * math.cos(a), r * math.sin(a), h * IN))
    for i in range(len(hs) - 1):
        mid = (hs[i] + hs[i + 1]) / 2
        red = any(a < mid < b for a, b in stripes)
        for s in range(seg):
            t = (s + 1) % seg
            faces.append((i * seg + s, i * seg + t, (i + 1) * seg + t, (i + 1) * seg + s))
            idx.append(int(red))
    top = len(verts)
    verts.append((0, 0, 15 * IN))
    last = (len(hs) - 1) * seg
    for s in range(seg):
        faces.append((last + s, last + (s + 1) % seg, top))
        idx.append(0)
    ob = mesh("Pin", verts, faces, mat("pin_white", "#fbf8f0", 0.18), smooth=True, hall=False)
    ob.data.materials.append(mat("pin_red", "#cf1f26", 0.2))
    ob.data.polygons.foreach_set("material_index", idx)
    # base cap, its own flat face
    return ob


def build_ball():
    r = 8.5 / 2 * IN
    bpy.ops.mesh.primitive_uv_sphere_add(segments=56, ring_count=32, radius=r)
    ob = bpy.context.object
    ob.name = "Ball"
    ob.data.materials.append(mat("ball", rough=0.12, image=marble_texture()))
    ob.data.shade_smooth()
    for i, (ax, ay, hr) in enumerate([(-0.14, 0.16, 0.0125), (0.14, 0.16, 0.0125), (0.0, -0.30, 0.0145)]):
        d = np.array([math.sin(ax), math.sin(ay), math.cos(ax) * math.cos(ay)])
        d /= np.linalg.norm(d)
        bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=hr, depth=0.07, location=d * r)
        c = bpy.context.object
        c.rotation_mode = "QUATERNION"
        from mathutils import Vector
        c.rotation_quaternion = Vector(d).to_track_quat("Z", "Y")
        c.data.materials.append(mat("ball_hole", "#0b0b0d", 0.8))
        m = ob.modifiers.new(f"hole{i}", "BOOLEAN")
        m.operation, m.object, m.solver, m.material_mode = "DIFFERENCE", c, "EXACT", "TRANSFER"
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.modifier_apply(modifier=m.name)
        bpy.data.objects.remove(c)
    return ob


def text(body, size, extrude, loc, material, hall=True, bevel=0.0):
    cu = bpy.data.curves.new("text", "FONT")
    cu.body, cu.size, cu.extrude, cu.bevel_depth = body, size, extrude, bevel
    cu.align_x, cu.align_y = "CENTER", "CENTER"
    cu.resolution_u = 6
    cu.font = bpy.data.fonts.load(os.path.join(HERE, "fonts", "Yellowtail.ttf"), check_existing=True)
    ob = bpy.data.objects.new("text", cu)
    scene.collection.objects.link(ob)
    ob.rotation_euler = (math.pi / 2, 0, 0)
    ob.location = loc
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    me.transform(ob.matrix_world)
    bpy.data.objects.remove(ob)
    me.materials.clear()
    me.materials.append(material)
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    me.uv_layers.new(name="UVMap")
    out = bpy.data.objects.new("text", me)
    scene.collection.objects.link(out)
    if hall:
        hall_objs.append(out)
    return out


def build_sweep():
    parts = [box(-0.755, 0.755, -0.02, 0.02, 0, 0.24, WHITE, hall=False),
             box(-0.755, 0.755, -0.024, -0.02, 0.03, 0.055, RED, hall=False),
             box(-0.755, 0.755, -0.024, -0.02, 0.185, 0.21, RED, hall=False),
             box(-0.74, -0.70, -0.015, 0.015, 0.24, 1.1, DARK, hall=False),
             box(0.70, 0.74, -0.015, 0.015, 0.24, 1.1, DARK, hall=False),
             text("Ten Pin", 0.15, 0.002, (0, -0.024, 0.122), DEEP, hall=False)]
    return join(parts, "Sweep")


def join(obs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    bpy.ops.object.join()
    ob = bpy.context.object
    ob.name = ob.data.name = name
    return ob


# ---------------------------------------------------------------- the hall
def build_lane(cx):
    floor(cx - HALF, cx + HALF, 0, LANE_END, 0, WOOD, [(0, 0), (1, 0), (1, 1), (0, 1)])
    r = GUTTER_W / 2
    for s in (-1, 1):
        gx = cx + s * (HALF + r)
        n = 8
        v, f = [], []
        for i in range(n + 1):
            a = math.pi + math.pi * i / n
            for y in (0, LANE_END):
                v.append((gx + r * math.cos(a), y, r * math.sin(a)))
        for i in range(n):
            f.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1))
        mesh("gutter", v, f, GUTTER, smooth=True)
        side_shape_x = gx + s * r
        box(min(side_shape_x, side_shape_x + s * 0.02), max(side_shape_x, side_shape_x + s * 0.02), 17.75, PIT_Y, -0.3, 0.9, WHITE, "zZ")
    # markers: seven arrows, approach-side dots, foul line
    for k in range(-3, 4):
        x, y = cx + k * 5 * LANE_W / 39, 4.75 - abs(k) * 0.16
        mesh("arrow", [(x - .019, y, .001), (x, y + .035, .001), (x + .019, y, .001), (x, y + .17, .001)], [(0, 1, 3), (1, 2, 3)], DARK)
    for k in (-4, -3, -2, 2, 3, 4):
        dot(cx + k * 3.4 * LANE_W / 39, 2.1)
    floor(cx - HALF, cx + HALF, -0.012, 0.012, 0.0012, DARK)
    for y in (-0.15, -3.6):
        for k in range(-3, 4):
            dot(cx + k * 5 * LANE_W / 39, y)
    # pit and pinsetter bay
    floor(cx - OUTER, cx + OUTER, LANE_END, PIT_Y, -0.28, DARK)
    mesh("deck_end", [(cx - OUTER, LANE_END, -0.28), (cx + OUTER, LANE_END, -0.28), (cx + OUTER, LANE_END, -0.12), (cx - OUTER, LANE_END, -0.12)], [(0, 3, 2, 1)], DARK)
    mesh("curtain", [(cx - OUTER, PIT_Y, -0.28), (cx + OUTER, PIT_Y, -0.28), (cx + OUTER, PIT_Y, 1.25), (cx - OUTER, PIT_Y, 1.25)], [(0, 1, 2, 3)], DEEP)
    mesh("bay_roof", [(cx - OUTER, MASK_Y, 1.25), (cx + OUTER, MASK_Y, 1.25), (cx + OUTER, PIT_Y, 1.25), (cx - OUTER, PIT_Y, 1.25)], [(0, 3, 2, 1)], DARK)
    box(cx - 0.6, cx + 0.6, MASK_Y + 0.10, MASK_Y + 0.22, 0.93, 0.99, PINLAMP)


def dot(x, y, r=0.011):
    mesh("dot", [(x + r * math.cos(a), y + r * math.sin(a), .001) for a in np.linspace(0, 2 * math.pi, 12, endpoint=False)], [tuple(range(12))], DARK)


def build_mural():
    y = MASK_Y
    mesh("mask", [(-HALL_X, y, MASK_Z), (HALL_X, y, MASK_Z), (HALL_X, y, CEIL), (-HALL_X, y, CEIL)], [(0, 1, 2, 3)], TEAL)
    mesh("mask_under", [(-HALL_X, y, MASK_Z), (HALL_X, y, MASK_Z), (HALL_X, y + .06, MASK_Z), (-HALL_X, y + .06, MASK_Z)], [(0, 3, 2, 1)], CREAM)
    X = HALL_X
    e = iter(np.arange(1, 60) * 0.004)          # each layer sits a little nearer the bowler
    rect = lambda x0, x1, z0, z1, m: wall_shape([(x0, z0), (x1, z0), (x1, z1), (x0, z1)], y - next(e), m)
    rect(-X, X, MASK_Z, 1.10, RED)
    rect(-X, X, 1.10, 1.15, CREAM)
    # two swooping boomerang bands behind the sign
    for col, off in ((DEEP, 0.0), (YELLOW, 0.34)):
        yy = y - next(e)
        for s in (-1, 1):
            pts_lo, pts_hi = [], []
            for i in range(25):
                t = i / 24
                x = s * (1.2 + t * (X - 1.2))
                z = 1.42 + off + 0.95 * t ** 1.7
                pts_lo.append((x, yy, z))
                pts_hi.append((x, yy, z + 0.06 + 0.22 * t))
            v = pts_lo + pts_hi
            f = [(i, i + 1, i + 26, i + 25) if s > 0 else (i + 1, i, i + 25, i + 26) for i in range(24)]
            mesh("swoosh", v, f, col)
    for x, z, r, m in ((-3.55, 1.72, .46, CREAM), (3.55, 1.72, .46, CREAM), (-2.25, 2.95, .36, YELLOW), (2.25, 2.95, .36, YELLOW),
                       (-4.2, 3.0, .24, CREAM), (4.2, 3.0, .24, CREAM), (-2.55, 1.62, .18, RED), (2.55, 1.62, .18, RED)):
        wall_star(x, z, r, y - next(e), m)
        wall_shape(disc(x, z, r * 0.12, 20), y - next(e), RED if m is not RED else CREAM)
    # sign: red lozenge with script lettering standing off it
    yy = y - next(e)
    w, h = 1.72, 0.66
    loz = [(w * abs(math.cos(a)) ** 0.62 * math.copysign(1, math.cos(a)), 2.22 + h * abs(math.sin(a)) ** 0.8 * math.copysign(1, math.sin(a))) for a in np.linspace(0, 2 * math.pi, 64, endpoint=False)]
    wall_shape([(x * 1.045, 2.22 + (z - 2.22) * 1.10) for x, z in loz], yy, CREAM)
    wall_shape(loz, yy - 0.006, RED)
    text("Ten Pin", 1.02, 0.03, (0, yy - 0.05, 2.25), mat("glow_sign", "#fff3d6", emit=1.3))
    for i in LANES:                              # lane number roundels
        cx = i * PITCH
        yy = y - next(e)
        wall_shape(disc(cx, 0.952, 0.115, 32), yy, CREAM)
        text(str(i + 3), 0.17, 0.001, (cx - 0.004, yy - 0.006, 0.955), RED)


def build_room():
    # approach planks reuse the lane's wood, one lane width per tile
    n = int(2 * HALL_X / LANE_W)
    tw = 2 * HALL_X / n
    for i in range(n):
        x0 = -HALL_X + i * tw
        floor(x0, x0 + tw, -4.7, 0, 0, WOOD, [(0, 0.0), (1, 0.0), (1, 0.235), (0, 0.235)])
    floor(-HALL_X, HALL_X, BACK_Y, -4.7, 0, CARPET)
    mesh("ceiling", [(-HALL_X, BACK_Y, CEIL), (HALL_X, BACK_Y, CEIL), (HALL_X, MASK_Y, CEIL), (-HALL_X, MASK_Y, CEIL)], [(0, 3, 2, 1)], CREAM)
    mesh("back", [(-HALL_X, BACK_Y, 0), (HALL_X, BACK_Y, 0), (HALL_X, BACK_Y, CEIL), (-HALL_X, BACK_Y, CEIL)], [(0, 3, 2, 1)], DEEP)
    for s in (-1, 1):
        X = s * HALL_X
        side = lambda a, b, z0, z1, d, m: side_shape([(a, z0), (b, z0), (b, z1), (a, z1)], X - s * d, m)
        side(BACK_Y, PIT_Y, 0, 1.0, 0, WALNUT)
        side(BACK_Y, PIT_Y, 1.0, CEIL, 0, TEAL)
        side(BACK_Y, MASK_Y, 1.0, 1.07, 0.006, CREAM)
        side(BACK_Y, MASK_Y, 3.0, 3.06, 0.006, YELLOW)
        for k in range(8):                       # fins and porthole lamps
            y = -3.4 + k * 2.75
            box(min(X, X - s * .10), max(X, X - s * .10), y - .05, y + .05, 0, CEIL, WALNUT, "zZ" + ("X" if s > 0 else "x"))
            c = y + 1.375
            if c < MASK_Y - .4:
                side_shape(disc(c, 2.05, .40, 36), X - s * .010, CREAM)
                side_shape(disc(c, 2.05, .33, 36), X - s * .014, RED)
                p = starburst(c, 2.05, .30)
                o = mesh("star", [(X - s * .018, a, b) for a, b in [(c, 2.05)] + p], [(0, i + 1, (i + 1) % len(p) + 1) for i in range(len(p))], CREAM)
                if o.data.polygons[0].normal.x * s > 0:
                    o.data.flip_normals()
                side_shape(disc(c, 2.05, .10, 24), X - s * .022, PORTHOLE)
        edge = sorted((X, s * (2 * PITCH + OUTER)))
        box(*edge, 0, MASK_Y + .4, -0.1, 0.03, WALNUT, "zY")
    for i in range(4):                           # capping between lanes
        a = (-2 + i) * PITCH + OUTER
        box(a, a + PITCH - 2 * OUTER, 0, MASK_Y + .4, -0.1, 0.03, WALNUT, "zY")
    for k in range(8):                           # ceiling: beams and light bars
        y = -4.2 + k * 2.9
        box(-HALL_X, HALL_X, y - .14, y + .14, CEIL - .16, CEIL, TEAL, "ZxX")
        if k < 7:
            box(-2.9, 2.9, y + 1.30, y + 1.60, CEIL - .05, CEIL - .01, LAMP, "Z")


def ball_return(cx):
    """Capsule-shaped rack with a hood, sitting between two lanes."""
    def ring(rx, ry, z, n=36):
        out = []
        for i in range(n):
            a = 2 * math.pi * i / n
            x, y = math.cos(a), math.sin(a)
            out.append((cx + rx * x, -2.0 + (ry - rx) * (1 if y > 0 else -1) * (abs(y) > 1e-6) + rx * y, z))
        return out
    prof = [(.12, .50, 0, RED), (.12, .50, .30, RED), (.20, .72, .36, CREAM), (.20, .72, .40, CREAM), (.17, .69, .41, DARK), (.15, .66, .385, DARK)]
    n = 36
    for (a, b, z, _), (a2, b2, z2, m) in zip(prof, prof[1:]):
        v = ring(a, b, z) + ring(a2, b2, z2)
        mesh("rack", v, [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)], m, smooth=False)
    mesh("rack_top", ring(.15, .66, .385), [tuple(range(n))], DARK)
    # hood at the lane end, where balls pop up
    v, f = [], []
    for j, y in enumerate(np.linspace(-1.62, -1.30, 7)):
        k = math.sqrt(max(0.0, 1 - ((j - 1) / 5.0) ** 2)) if j > 1 else 1
        for i in range(13):
            a = math.pi * i / 12
            v.append((cx + .185 * k * math.cos(a), y, .40 + .27 * k * math.sin(a)))
    for j in range(6):
        for i in range(12):
            f.append((j * 13 + i, j * 13 + i + 1, (j + 1) * 13 + i + 1, (j + 1) * 13 + i))
    mesh("hood", v, f, TEAL, smooth=True)
    for k, m in enumerate((mat("ball_y", "#e0a21c", .1), mat("ball_t", "#17807c", .1), mat("ball_r", "#a81d2c", .1))):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=28, ring_count=16, radius=.108, location=(cx, -1.86 - k * .222, .385 + .108))
        o = bpy.context.object
        o.data.materials.append(m)
        o.data.shade_smooth()
        bpy.ops.object.transform_apply(location=True)
        hall_objs.append(o)


def denoise(img):
    """Runs a baked image through Open Image Denoise in the compositor; returns its RGBA floats."""
    ng = bpy.data.node_groups.new("denoise", "CompositorNodeTree")
    ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    src, dn, out = (ng.nodes.new(t) for t in ("CompositorNodeImage", "CompositorNodeDenoise", "NodeGroupOutput"))
    src.image = img
    ng.links.new(src.outputs[0], dn.inputs[0])
    ng.links.new(dn.outputs[0], out.inputs[0])
    tmp = bpy.data.scenes.new("denoise")          # an empty scene, so only the compositor does any work
    tmp.compositing_node_group = ng
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    tmp.collection.objects.link(cam)
    tmp.camera = cam
    r = tmp.render
    r.engine, tmp.cycles.samples, tmp.cycles.device = "CYCLES", 1, "CPU"
    r.compositor_device = "CPU"
    r.resolution_x = r.resolution_y = LM_SIZE
    r.resolution_percentage = 100
    r.image_settings.file_format, r.image_settings.color_depth = "OPEN_EXR", "32"
    r.filepath = os.path.join(bpy.app.tempdir, "denoised.exr")
    bpy.ops.render.render(write_still=True, scene=tmp.name)
    res = bpy.data.images.load(r.filepath)
    px = np.empty(LM_SIZE * LM_SIZE * 4, np.float32)
    res.pixels.foreach_get(px)
    return px


def bake(hall):
    me = hall.data
    lm = me.uv_layers.new(name="Lightmap")
    me.uv_layers.active = lm
    bpy.ops.object.select_all(action="DESELECT")
    hall.select_set(True)
    bpy.context.view_layer.objects.active = hall
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(50), island_margin=0.0015, area_weight=0.0, correct_aspect=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    img = bpy.data.images.new("lightmap", LM_SIZE, LM_SIZE, float_buffer=True, is_data=True)
    for m in me.materials:
        n = m.node_tree.nodes.new("ShaderNodeTexImage")
        n.image = img
        m.node_tree.nodes.active = n
    scene.render.engine = "CYCLES"
    c = scene.cycles
    c.samples, c.device, c.max_bounces, c.diffuse_bounces = LM_SAMPLES, "CPU", 6, 5
    c.caustics_reflective = c.caustics_refractive = False
    c.sample_clamp_indirect = 4
    w = bpy.data.worlds.new("w")
    scene.world = w
    w.color = (0, 0, 0)
    # hidden wash light for the mural
    la = bpy.data.lights.new("wash", "AREA")
    la.shape, la.size, la.size_y, la.energy, la.color = "RECTANGLE", 8.6, 0.25, 170, (1, .93, .8)
    lo = bpy.data.objects.new("wash", la)
    lo.location = (0, MASK_Y - 1.3, CEIL - .25)
    lo.rotation_euler = (math.radians(48), 0, 0)
    scene.collection.objects.link(lo)
    b = scene.render.bake
    b.margin = 12
    b.use_pass_direct = b.use_pass_indirect = True
    b.use_pass_color = False
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=12)
    px = denoise(img)
    px = px.reshape(LM_SIZE, LM_SIZE, 4)[..., :3]
    lit = px[px.max(axis=2) > 0]
    scale = float(np.percentile(lit, 97.5))
    print("lightmap median %.3f  97.5%% %.3f  max %.3f" % (np.median(lit), scale, lit.max()))
    enc = np.clip(px / scale, 0, 1)
    enc = np.where(enc <= .0031308, enc * 12.92, 1.055 * enc ** (1 / 2.4) - .055)
    out = bpy.data.images.new("lm_out", LM_SIZE, LM_SIZE)
    out.pixels.foreach_set(np.dstack([enc, np.ones((LM_SIZE, LM_SIZE), np.float32)]).astype(np.float32).ravel())
    out.filepath_raw, out.file_format = os.path.join(OUT, "lightmap.jpg"), "JPEG"
    scene.render.image_settings.quality = 90
    out.save(quality=90)
    return scale


def bake_cleanup(me):
    for m in me.materials:
        nt = m.node_tree
        nt.nodes.remove(nt.nodes.active)


def export(obs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, name), export_format="GLB", use_selection=True, export_yup=True,
                              export_image_format="JPEG", export_jpeg_quality=86, export_animations=False)


for lane in LANES:
    build_lane(lane * PITCH)
build_mural()
build_room()
ball_return(PITCH / 2)
ball_return(-PITCH * 1.5)
hall = join(hall_objs, "Hall")
light_scale = bake(hall)
bake_cleanup(hall.data)
export([hall], "alley.glb")
bpy.data.objects.remove(hall)
export([build_pin(), build_ball(), build_sweep()], "props.glb")
files = {f: os.path.getsize(os.path.join(OUT, f)) for f in ("alley.glb", "props.glb", "lightmap.jpg")}
json.dump({"lightmapScale": round(light_scale, 4), "bytes": files}, open(os.path.join(OUT, "assets.json"), "w"), indent=2)
print(files)
