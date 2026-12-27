"""Builds every 3D asset for the game with Blender (tested with bpy 5.3.1).

    python tools/blender/build_assets.py [--quick] [--props]     # --props: only the pins, balls and tray

Writes assets/alley.glb (static hall), assets/neon.glb (its tubes and light strips),
assets/props.glb (pins, ball, sweep, ball tray) and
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
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "..", "assets"))
QUICK = "--quick" in sys.argv
PROPS = "--props" in sys.argv
LM_SIZE = 1024 if QUICK else 2048
LM_SAMPLES = 24 if QUICK else 72      # the denoiser does the rest

IN = 0.0254
LANE_W = 41.5 * IN
GUTTER_W = 9.25 * IN
LANE_END = 19.16          # end of the pin deck
PITCH = 1.76              # lane centre to lane centre (src/layout.js holds the same numbers)
HALF = LANE_W / 2
OUTER = HALF + GUTTER_W
HALL_X = 9.6
BACK_Y = -12.0
MASK_Y = 17.62
MASK_Z = 0.80
CEIL = 4.8
PIT_Y = 20.1
LANES = range(-4, 5)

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


def from_pil(name, im):
    return image_from(name, np.asarray(im.convert("RGB"))[::-1].astype(np.float32) / 255)


def carpet_texture():
    """The dark, squiggly carpet every late-night alley seems to own."""
    n, k = 1024, 2
    im = Image.new("RGB", (n * k, n * k), "#17123a")
    d = ImageDraw.Draw(im)
    cols = ["#ff3d9a", "#25d5e8", "#ffc13b", "#8a5cff", "#5ee06a"]
    for i in range(46):
        c = cols[i % 5]
        x, y = rng.integers(0, n * k, 2)
        s, t = rng.integers(60, 170), rng.random() * 6.28
        for dx in (-n * k, 0, n * k):            # draw across the edges so it tiles
            for dy in (-n * k, 0, n * k):
                X, Y = x + dx, y + dy
                if i % 3 == 0:
                    d.line([(X + j * 7 * math.cos(t) - 22 * math.sin(j / 3) * math.sin(t), Y + j * 7 * math.sin(t) + 22 * math.sin(j / 3) * math.cos(t)) for j in range(34)], fill=c, width=12, joint="curve")
                elif i % 3 == 1:
                    d.ellipse([X - s / 2, Y - s / 2, X + s / 2, Y + s / 2], outline=c, width=12)
                else:
                    d.polygon([(X + s * .6 * math.cos(t + a), Y + s * .6 * math.sin(t + a)) for a in (0, 2.1, 4.2)], outline=c, width=12)
    return from_pil("carpet", im.resize((n // 2, n // 2), Image.LANCZOS))


def pin_texture():
    """Painted coat of a used pin: neck stripes, badge, base ring, scuffs. u goes round, v goes up."""
    n, k = 1024, 2
    im = Image.new("RGB", (n * k, n * k), "#fbfaf6")
    d = ImageDraw.Draw(im, "RGBA")
    Y = lambda inch: (1 - inch / 15) * n * k
    for a, b in ((9.05, 9.72), (10.28, 10.95)):
        d.rectangle([0, Y(b), n * k, Y(a)], fill="#c70f1b")
    d.rectangle([0, Y(0.42), n * k, Y(0)], fill="#d9d5ca")           # nylon base ring
    d.rectangle([0, Y(0.47), n * k, Y(0.42)], fill="#6f6a62")
    f = ImageFont.truetype(os.path.join(HERE, "fonts", "Yellowtail.ttf"), 250)
    wide = 15 / (math.pi * 4.6)                                      # undo the squash of wrapping round the belly
    for u in (0.25, 0.75):
        badge = Image.new("RGBA", (760, 520), (0, 0, 0, 0))
        g = ImageDraw.Draw(badge)
        pts = [(380 + (118 if i % 2 == 0 else 48) * math.cos(-math.pi / 2 + i * math.pi / 5), 125 + (118 if i % 2 == 0 else 48) * math.sin(-math.pi / 2 + i * math.pi / 5)) for i in range(10)]
        g.polygon(pts, fill="#c70f1b")
        g.text((380, 350), "Ten Pin", font=f, fill="#c70f1b", anchor="mm")
        w = int(760 * .62 * wide)
        badge = badge.resize((w, int(520 * .62)), Image.LANCZOS)
        im.paste(badge, (int(u * n * k - w / 2), int(Y(7.1))), badge)
    for i in range(240):                                             # scuffs, thickest where pins meet each other
        h = rng.normal(4.6, 1.0) if i % 4 else rng.uniform(0.6, 14)
        x, y, ln = rng.uniform(0, n * k), Y(h), rng.uniform(8, 80)
        g_ = int(rng.uniform(60, 150))
        d.line([(x, y), (x + ln, y + rng.normal(0, 14))], fill=(g_, g_, g_ + 6, int(rng.uniform(18, 95))), width=int(rng.integers(1, 5)))
    a = np.asarray(im.resize((n, n), Image.LANCZOS)).astype(np.float32) / 255
    a = a * (0.965 + 0.035 * smooth_noise(n, n, 24, 16))[..., None]
    return image_from("pin", np.clip(a[::-1], 0, 1))


WOOD = mat("wood", rough=0.25, image=wood_texture())
WALL, MASK, ROOF = mat("wall", "#43348c"), mat("mask", "#2c2168"), mat("ceiling", "#221b4a")
PANEL, CURTAIN, CAP = mat("panel", "#8e86bd"), mat("curtain", "#17113a"), mat("cap", "#2b2547", 0.25)
WHITE, DARK, GUTTER = mat("white", "#f2f0fa"), mat("dark", "#141122"), mat("gutter", "#4a4660", 0.35)
CARPET, CHROME = mat("carpet", image=carpet_texture()), mat("chrome", "#c9ccd8", 0.15)
SOFA, SOFA2 = mat("sofa", "#c2256f"), mat("sofa2", "#158a99")
PINLAMP = mat("glow_pins", "#f4f2ff", emit=20.0)
PINK, CYAN, AMBER = mat("glow_pink", "#ff2f92", emit=34.0), mat("glow_cyan", "#1fd3f0", emit=26.0), mat("glow_amber", "#ffb52e", emit=26.0)
VIOLET, LIME = mat("glow_violet", "#8d55ff", emit=34.0), mat("glow_lime", "#5cf07a", emit=22.0)
LED = mat("glow_led", "#a35cff", emit=13.0)       # the strips along every lane; the game animates them
TVGLOW = mat("glow_tv", "#7fa8ff", emit=1.6)

# ---------------------------------------------------------------- mesh helpers
hall_objs = []      # surfaces the bake lights
glow_objs = []      # neon: lights the bake, but needs no lightmap of its own
bake_only = []      # screens: they light the bake, and the game draws its own on top


def keep(ob, material):
    (bake_only if material.name == "glow_tv" else glow_objs if material.name.startswith("glow_") else hall_objs).append(ob)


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
        keep(ob, material)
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


def tube(pts, material, r=0.016, closed=False, sides=5):
    """Neon tube along a polyline of (x, y, z) points."""
    P = np.array(pts, float)
    n = len(P)
    v, f = [], []
    for i in range(n):
        a = P[(i - 1) % n] if closed or i else P[i]
        b = P[(i + 1) % n] if closed or i < n - 1 else P[i]
        t = (b - a) / (np.linalg.norm(b - a) + 1e-9)
        ref = np.array([0, 1.0, 0]) if abs(t[1]) < 0.9 else np.array([1.0, 0, 0])
        u = np.cross(t, ref)
        u /= np.linalg.norm(u)
        w = np.cross(t, u)
        for k in range(sides):
            q = 2 * math.pi * k / sides
            v.append(tuple(P[i] + r * (math.cos(q) * u + math.sin(q) * w)))
    for i in range(n if closed else n - 1):
        j = (i + 1) % n
        for k in range(sides):
            m = (k + 1) % sides
            f.append((i * sides + k, j * sides + k, j * sides + m, i * sides + m))
    return mesh("tube", v, f, material, smooth=True)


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


def build_pin(name, seg, hs, material):
    """Lathed pin with a wrap-round UV map; the ring list decides how smooth the outline is."""
    verts = [(pin_radius(h) * IN * math.cos(2 * math.pi * k / seg), pin_radius(h) * IN * math.sin(2 * math.pi * k / seg), h * IN) for h in hs for k in range(seg)]
    faces, uvs = [], []
    for i in range(len(hs) - 1):
        for k in range(seg):
            t = (k + 1) % seg
            faces.append((i * seg + k, i * seg + t, (i + 1) * seg + t, (i + 1) * seg + k))
            uvs += [(k / seg, hs[i] / 15), ((k + 1) / seg, hs[i] / 15), ((k + 1) / seg, hs[i + 1] / 15), (k / seg, hs[i + 1] / 15)]
    top, last = len(verts), (len(hs) - 1) * seg
    verts += [(0, 0, 15 * IN), (0, 0, 0)]
    for k in range(seg):
        faces.append((last + k, last + (k + 1) % seg, top))
        uvs += [(k / seg, hs[-1] / 15), ((k + 1) / seg, hs[-1] / 15), ((k + .5) / seg, 1)]
        faces.append(((k + 1) % seg, k, top + 1))
        uvs += [(0.5, 0.01)] * 3
    ob = mesh(name, verts, faces, material, smooth=True, hall=False)
    ob.data.uv_layers[0].data.foreach_set("uv", np.array(uvs, np.float32).ravel())
    return ob


def build_pins():
    m = mat("pin", rough=0.14, image=pin_texture())
    fine = [0, 0.12, 0.35, 0.75, 1.3, 1.9, 2.5, 3.1, 3.7, 4.2, 4.7, 5.2, 5.8, 6.4, 7, 7.5, 8, 8.5, 9, 9.4, 9.8, 10.2, 10.6, 11, 11.4, 11.8, 12.2, 12.6, 13, 13.4, 13.75, 14.05, 14.3, 14.52, 14.7, 14.84, 14.94]
    return [build_pin("Pin", 40, fine, m), build_pin("PinFar", 14, [0, 0.75, 2.2, 3.4, 4.6, 5.9, 7.2, 8.6, 10, 11.4, 12.6, 13.5, 14.3, 14.8], m)]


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


def text(body, size, extrude, loc, material, hall=True, bevel=0.0, neon=False):
    cu = bpy.data.curves.new("text", "FONT")
    cu.body, cu.size, cu.extrude, cu.bevel_depth = body, size, extrude, bevel
    if neon:
        cu.fill_mode, cu.bevel_resolution = "NONE", 1
    cu.align_x, cu.align_y = "CENTER", "CENTER"
    cu.resolution_u = 4 if neon else 6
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
        keep(out, material)
    return out


SWEEPNEON = mat("sweep_neon", "#ff2f92", emit=1.0)


def build_sweep():
    parts = [box(-0.755, 0.755, -0.02, 0.02, 0, 0.24, CURTAIN, hall=False),
             box(-0.755, 0.755, -0.024, -0.02, 0.03, 0.055, SWEEPNEON, hall=False),
             box(-0.755, 0.755, -0.024, -0.02, 0.185, 0.21, SWEEPNEON, hall=False),
             box(-0.74, -0.70, -0.015, 0.015, 0.24, 1.1, DARK, hall=False),
             box(0.70, 0.74, -0.015, 0.015, 0.24, 1.1, DARK, hall=False),
             text("Ten Pin", 0.15, 0.002, (0, -0.024, 0.122), SWEEPNEON, hall=False)]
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
        box(min(side_shape_x, side_shape_x + s * 0.02), max(side_shape_x, side_shape_x + s * 0.02), 17.75, PIT_Y, -0.3, 0.9, PANEL, "zZ")
    # markers: seven arrows, approach-side dots, foul line
    for k in range(-3, 4):
        x, y = cx + k * 5 * LANE_W / 39, 4.75 - abs(k) * 0.16
        mesh("arrow", [(x - .019, y, .001), (x, y + .035, .001), (x + .019, y, .001), (x, y + .17, .001)], [(0, 1, 3), (1, 2, 3)], DARK)
    for k in (-4, -3, -2, 2, 3, 4):
        dot(cx + k * 3.4 * LANE_W / 39, 2.1)
    floor(cx - HALF, cx + HALF, -0.012, 0.012, 0.0012, DARK)
    for y in (-0.15, -3.9):
        for k in range(-3, 4):
            dot(cx + k * 5 * LANE_W / 39, y)
    # pit and pinsetter bay
    floor(cx - OUTER, cx + OUTER, LANE_END, PIT_Y, -0.28, DARK)
    mesh("deck_end", [(cx - OUTER, LANE_END, -0.28), (cx + OUTER, LANE_END, -0.28), (cx + OUTER, LANE_END, -0.12), (cx - OUTER, LANE_END, -0.12)], [(0, 3, 2, 1)], DARK)
    mesh("curtain", [(cx - OUTER, PIT_Y, -0.28), (cx + OUTER, PIT_Y, -0.28), (cx + OUTER, PIT_Y, 1.25), (cx - OUTER, PIT_Y, 1.25)], [(0, 1, 2, 3)], CURTAIN)
    mesh("bay_roof", [(cx - OUTER, MASK_Y, 1.25), (cx + OUTER, MASK_Y, 1.25), (cx + OUTER, PIT_Y, 1.25), (cx - OUTER, PIT_Y, 1.25)], [(0, 3, 2, 1)], DARK)
    box(cx - 0.6, cx + 0.6, MASK_Y + 0.10, MASK_Y + 0.22, 0.93, 0.99, PINLAMP)


def dot(x, y, r=0.011):
    mesh("dot", [(x + r * math.cos(a), y + r * math.sin(a), .001) for a in np.linspace(0, 2 * math.pi, 12, endpoint=False)], [tuple(range(12))], DARK)


def pin_outline(cx, cz, h, n=18):
    """Neon pin silhouette, h metres tall."""
    side = [(pin_radius(t) / 15 * h, (t / 15 - .5) * h) for t in np.linspace(0, 14.95, n)]
    return [(cx + x, cz + z) for x, z in side] + [(cx - x, cz + z) for x, z in reversed(side)]


def build_mural():
    y = MASK_Y
    X = HALL_X
    mesh("mask", [(-X, y, MASK_Z), (X, y, MASK_Z), (X, y, CEIL), (-X, y, CEIL)], [(0, 1, 2, 3)], MASK)
    mesh("mask_under", [(-X, y, MASK_Z), (X, y, MASK_Z), (X, y + .06, MASK_Z), (-X, y + .06, MASK_Z)], [(0, 3, 2, 1)], CURTAIN)
    line = lambda pts, m, r=.016, closed=False, d=.03: tube([(x, y - d, z) for x, z in pts], m, r, closed)
    line([(-X, .83), (X, .83)], CYAN, .014)
    line([(-X, 1.30), (X, 1.30)], PINK, .014)
    for i in LANES:
        cx = i * PITCH
        text(str(i + 5), 0.30, 0, (cx, y - .03, 1.065), AMBER if i == 0 else CYAN, neon=True, bevel=.008)
        # screen housing: the game puts live scores on the front
        box(cx - .79, cx + .79, y - .11, y, 1.43, 2.36, DARK, "Y")
        mesh("tv", [(cx - .75, y - .112, 1.473), (cx + .75, y - .112, 1.473), (cx + .75, y - .112, 2.317), (cx - .75, y - .112, 2.317)], [(0, 1, 2, 3)], TVGLOW)
        # and the one hanging over the foul line, facing the bowlers
        box(cx - .70, cx + .70, 1.97, 2.07, 2.66, 3.46, DARK)
        for px in (-.45, .45):
            box(cx + px - .015, cx + px + .015, 2.0, 2.03, 3.46, CEIL, CAP, "zZ")
        mesh("tv", [(cx - .66, 1.968, 2.70), (cx + .66, 1.968, 2.70), (cx + .66, 1.968, 3.42), (cx - .66, 1.968, 3.42)], [(0, 1, 2, 3)], TVGLOW)
    # the sign
    text("Ten Pin", 1.75, 0, (0, y - .10, 3.62), PINK, neon=True, bevel=.017)
    w, h = 2.55, .93
    loz = [(w * abs(math.cos(a)) ** .62 * math.copysign(1, math.cos(a)), 3.60 + h * abs(math.sin(a)) ** .8 * math.copysign(1, math.sin(a))) for a in np.linspace(0, 2 * math.pi, 56, endpoint=False)]
    line(loz, CYAN, .02, True)
    line([(x * 1.05, 3.60 + (z - 3.60) * 1.1) for x, z in loz], VIOLET, .012, True)
    for s in (-1, 1):
        for k, m in enumerate((PINK, VIOLET, CYAN)):          # swooshes run out from the sign
            line([(s * (2.9 + t * (X - 2.9)), 2.72 + k * .13 + (.75 + .12 * k) * t ** 1.7) for t in np.linspace(0, 1, 20)], m, .014)
        for cx, cz, r, m in ((3.35, 4.1, .42, AMBER), (5.1, 4.25, .30, PINK), (8.6, 2.95, .34, AMBER)):
            line(starburst(s * cx, cz, r, inner=.2), m, .011, True)
        line(pin_outline(s * 6.6, 4.05, 1.05), CYAN, .015, True)
        line(pin_outline(s * 7.25, 3.98, .85), PINK, .013, True)
        line(disc(s * 8.25, 4.0, .33, 28), LIME, .015, True)
        for hx, hz in ((-.08, .10), (.06, .13), (.02, -.02)):
            line(disc(s * 8.25 + hx, 4.0 + hz, .035, 10), LIME, .008, True)


def build_room():
    # approach planks reuse the lane's wood, one lane width per tile
    n = int(2 * HALL_X / LANE_W)
    tw = 2 * HALL_X / n
    for i in range(n):
        x0 = -HALL_X + i * tw
        floor(x0, x0 + tw, -4.7, 0, 0, WOOD, [(0, 0.0), (1, 0.0), (1, 0.235), (0, 0.235)])
    X = HALL_X
    floor(-X, X, BACK_Y, -4.7, 0, CARPET, [(0, 0), (2 * X / 2.4, 0), (2 * X / 2.4, 7.3 / 2.4), (0, 7.3 / 2.4)])
    tube([(-X, -4.7, .008), (X, -4.7, .008)], VIOLET, .012)
    mesh("ceiling", [(-X, BACK_Y, CEIL), (X, BACK_Y, CEIL), (X, MASK_Y, CEIL), (-X, MASK_Y, CEIL)], [(0, 3, 2, 1)], ROOF)
    mesh("back", [(-X, BACK_Y, 0), (X, BACK_Y, 0), (X, BACK_Y, CEIL), (-X, BACK_Y, CEIL)], [(0, 3, 2, 1)], WALL)
    for k in range(9):                           # neon chevrons overhead, pointing at the pins
        y = -7.5 + k * 2.9
        m = (PINK, CYAN, VIOLET)[k % 3]
        tube([(-X + .5, y, CEIL - .07), (0, y + 1.7, CEIL - .07), (X - .5, y, CEIL - .07)], m, .022)
    for s in (-1, 1):
        x = s * X
        side_shape([(BACK_Y, 0), (PIT_Y, 0), (PIT_Y, CEIL), (BACK_Y, CEIL)], x, WALL)
        for z, m in ((.95, CYAN), (4.3, PINK)):
            tube([(x - s * .04, BACK_Y, z), (x - s * .04, MASK_Y, z)], m, .016)
        for k in range(6):                       # neon pictures down each wall
            c = -5.5 + k * 4.2
            at = lambda pts, m, r=.018: tube([(x - s * .05, a, b) for a, b in pts], m, r, True)
            if k % 3 == 0:
                at(pin_outline(c - .35, 2.6, 2.0), PINK)
                at(pin_outline(c + .45, 2.5, 1.7), CYAN)
            elif k % 3 == 1:
                at(starburst(c, 2.6, 1.0, inner=.2), AMBER, .015)
            else:
                at(disc(c, 2.6, .8, 36), LIME)
                for hx, hz in ((-.18, .28), (.14, .34), (.04, -.02)):
                    at(disc(c + hx, 2.6 + hz, .08, 12), LIME, .012)
        edge = sorted((x, s * (LANES[-1] * PITCH + OUTER)))
        box(*edge, 0, MASK_Y + .4, -0.1, 0.03, CAP, "zY")
        led(s * (LANES[-1] * PITCH + OUTER + .012))
        for bx, m in ((3.4, SOFA), (6.6, SOFA2)):  # lounge seats behind the approach
            x0, x1 = sorted((s * bx, s * (bx + 2.2)))
            box(x0, x1, -7.6, -6.9, .1, .45, m, "z")
            box(x0, x1, -7.9, -7.55, .1, .95, m, "z")
            box(x0, x1, -7.55, -7.0, .02, .1, VIOLET, "zZ")
    for i in LANES[:-1]:                         # capping between lanes, with a light strip down each edge
        a = i * PITCH + OUTER
        b = a + PITCH - 2 * OUTER
        box(a, b, 0, MASK_Y + .4, -0.1, 0.03, CAP, "zY")
        led(a + .012)
        led(b - .012)
        box(a + .03, b - .03, 17.70, 17.75, .03, .80, CURTAIN, "zZY")
        tube([((a + b) / 2, 17.68, .05), ((a + b) / 2, 17.68, .78)], VIOLET, .014)


def led(x):
    box(x - .010, x + .010, 0.02, MASK_Y, 0.03, 0.040, LED, "zyY")


def stadium(straight, r, n=28):
    """Points round a long oval centred on the origin, long side along x."""
    out = []
    for i in range(n):
        a = 2 * math.pi * i / n + math.pi / n
        out.append((math.copysign(straight, math.cos(a)) + r * math.cos(a), r * math.sin(a)))
    return out


def shell(prof, straight, cx=0.0, cy=0.0, hall=True, turn=False):
    """Stacks stadium outlines: prof is a list of (radius, height, material for the band below)."""
    out = []
    ring = lambda r, z: [(cx + (y if turn else x), cy + (x if turn else y), z) for x, y in stadium(straight, r)]
    n = 28
    for (r0, z0, _), (r1, z1, m) in zip(prof, prof[1:]):
        f = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        out.append(mesh("shell", ring(r0, z0) + ring(r1, z1), [q[::-1] for q in f] if turn else f, m, hall=hall))
    r, z, m = prof[-1]
    out.append(mesh("shell_top", ring(r, z), [tuple(range(n))[::-1] if turn else tuple(range(n))], m, hall=hall))
    return out


def ball_return(cx):
    """Rack between two of the other lanes."""
    shell([(.12, 0, DARK), (.12, .30, DARK), (.20, .36, CAP), (.20, .385, PINK), (.20, .41, CAP), (.17, .41, CAP), (.15, .385, DARK)], .50, cx, -2.0, turn=True)
    for k, m in enumerate((mat("ball_y", "#e0a21c", .1), mat("ball_t", "#12a5b0", .1), mat("ball_p", "#d0247a", .1), mat("ball_v", "#6b43d6", .1))):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=22, ring_count=12, radius=.108, location=(cx, -1.6 - k * .235, .385 + .108))
        o = bpy.context.object
        o.data.materials.append(m)
        o.data.shade_smooth()
        bpy.ops.object.transform_apply(location=True)
        hall_objs.append(o)


def build_tray():
    """The player's own ball carousel. Balls ride at radius .155 round the island (see src/tray.js)."""
    glow = mat("tray_neon", "#ff2f92", emit=1.0)
    glow2 = mat("tray_neon2", "#1fd3f0", emit=1.0)
    body, belt = mat("tray_body", "#2a2350", 0.22), mat("tray_belt", "#0d0b18", 0.5)
    parts = shell([(.17, 0, body), (.17, .04, body), (.17, .055, glow2), (.17, .07, body), (.17, .28, body), (.285, .36, body), (.29, .40, body), (.29, .415, glow), (.29, .45, body), (.265, .455, CHROME), (.255, .40, body), (.255, .395, belt)], .62, hall=False)
    parts += shell([(.05, .39, body), (.05, .43, body), (.05, .442, glow2), (.03, .46, body)], .62, hall=False)
    return join(parts, "Tray")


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
    bpy.ops.uv.smart_project(angle_limit=math.radians(50), island_margin=0.0010, area_weight=0.0, correct_aspect=False)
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
    la.shape, la.size, la.size_y, la.energy, la.color = "RECTANGLE", 17, 0.25, 60, (.75, .6, 1)
    lo = bpy.data.objects.new("wash", la)
    lo.location = (0, MASK_Y - 1.3, CEIL - .25)
    lo.rotation_euler = (math.radians(48), 0, 0)
    scene.collection.objects.link(lo)
    # a dim, even light over the lanes and seats: the neon alone would leave the boards too dark to read
    for y, depth, watts, col in ((8.5, 16, 330, (1, .86, .84)), (-2.4, 4.4, 150, (1, .84, .88)), (-8.5, 6, 90, (.7, .6, 1))):
        fl = bpy.data.lights.new("fill", "AREA")
        fl.shape, fl.size, fl.size_y, fl.energy, fl.color = "RECTANGLE", 17, depth, watts, col
        fo = bpy.data.objects.new("fill", fl)
        fo.location = (0, y, CEIL - .2)
        scene.collection.objects.link(fo)
    b = scene.render.bake
    b.margin = 12
    b.use_pass_direct = b.use_pass_indirect = True
    b.use_pass_color = False
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=12)
    px = denoise(img)
    px = px.reshape(LM_SIZE, LM_SIZE, 4)[..., :3]
    lit = px[px.max(axis=2) > 0]
    scale = float(min(np.percentile(lit, 99), 14 * np.median(lit)))   # brighter than this is just white
    print("lightmap median %.3f  white at %.3f  max %.3f" % (np.median(lit), scale, lit.max()))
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


def export(obs, name, bare=False):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, name), export_format="GLB", use_selection=True, export_yup=True,
                              export_image_format="JPEG", export_jpeg_quality=86, export_animations=False,
                              export_normals=not bare, export_texcoords=not bare)


if not PROPS:
    for lane in LANES:
        build_lane(lane * PITCH)
    build_mural()
    build_room()
    for k in (-3.5, -1.5, 1.5, 3.5):
        ball_return(k * PITCH)
    hall = join(hall_objs, "Hall")
    neon = join(glow_objs, "Neon")
    print("triangles: hall %d, neon %d" % tuple(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in (hall, neon)))
    light_scale = bake(hall)
    bake_cleanup(hall.data)
    export([hall], "alley.glb")
    export([neon], "neon.glb", bare=True)
    for o in (hall, neon, *bake_only):
        bpy.data.objects.remove(o)
export([*build_pins(), build_ball(), build_sweep(), build_tray()], "props.glb")
files = {f: os.path.getsize(os.path.join(OUT, f)) for f in ("alley.glb", "neon.glb", "props.glb", "lightmap.jpg", "ao.jpg", "throws.json") if os.path.exists(os.path.join(OUT, f))}
if PROPS:
    light_scale = json.load(open(os.path.join(OUT, "assets.json")))["lightmapScale"]
json.dump({"lightmapScale": round(light_scale, 4), "bytes": files}, open(os.path.join(OUT, "assets.json"), "w"), indent=2)
print(files)
