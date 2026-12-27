"""Copies the game into a folder ready to publish as a claude.ai artifact.

    python3 tools/package_artifact.py OUT_DIR

That host does not serve .glb files, so they are wrapped as base64 JSON and
assets.json is marked `wrapped`; src/scene.js reads either form.
"""
import base64
import json
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.abspath(sys.argv[1])
if os.path.exists(out) and os.listdir(out):
    sys.exit(f"{out} is not empty")
os.makedirs(os.path.join(out, "assets"), exist_ok=True)
for f in ("index.html", "style.css"):
    shutil.copy(os.path.join(ROOT, f), out)
for d in ("src", "vendor"):
    shutil.copytree(os.path.join(ROOT, d), os.path.join(out, d), ignore=shutil.ignore_patterns("LICENSE"))
for lib in ("three", "rapier"):
    shutil.copy(os.path.join(ROOT, "vendor", lib, "LICENSE"), os.path.join(out, "vendor", lib, "LICENSE.txt"))
info = json.load(open(os.path.join(ROOT, "assets", "assets.json")))
info["wrapped"] = True
for name in list(info["bytes"]):
    src = os.path.join(ROOT, "assets", name)
    if name.endswith(".glb"):
        dst = os.path.join(out, "assets", name[:-4] + ".json")
        json.dump({"glb": base64.b64encode(open(src, "rb").read()).decode()}, open(dst, "w"))
        info["bytes"][name] = os.path.getsize(dst)
    else:
        shutil.copy(src, os.path.join(out, "assets"))
json.dump(info, open(os.path.join(out, "assets", "assets.json"), "w"))
