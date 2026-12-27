# Ten Pin

A classic ten-pin bowling game that runs in the browser: one to four players, ten frames, real pin physics and a proper scoresheet, in a 1960s alley modelled and lit in Blender.

## Play it locally

It is a static site with no build step, but it has to be served over HTTP:

```bash
npm start
```

Then open http://localhost:8080.

| | Mouse or touch | Keys |
|---|---|---|
| Move | Drag the ball, or the Stand slider | Left and right arrows |
| Aim | Drag the lane, or the Aim slider | A and D |
| Spin | Spin slider | Q and E |
| Bowl | Hold the Bowl button, let go to throw | Hold Space, let go |

The first part of the lane is oiled, so a spun ball slides straight and only hooks near the pins. Going past about 85% power costs accuracy. The game in progress is saved in the browser.

## How it is put together

- `src/physics.js`: the lane, ball, pins and pin-setting machine, on Rapier. No graphics, so tests can run it.
- `src/scoring.js`: the rules. A game is only a list of rolls; the scoresheet is worked out from it.
- `src/scene.js`: Three.js view of the alley, floor reflections and camera.
- `src/main.js`, `src/ui.js`, `src/audio.js`: turns and controls, the scoresheet and cards, synthesised sound.
- `assets/`: built by Blender, do not edit by hand.
- `vendor/`: Three.js 0.187.0 (MIT) and Rapier 0.21.0 (Apache-2.0), unmodified apart from a removed source-map comment.

```bash
npm test
```

`node tools/shot-stats.mjs` prints pin counts over a sweep of shots, which helps when changing the physics.

## Rebuilding the 3D assets

The models, textures and baked lighting all come from one script. It needs Python 3.13 and about 1 GB of disk for Blender's Python package:

```bash
pip install bpy==5.3.1
```

```bash
python tools/blender/build_assets.py
```

Add `--quick` for a rough bake in about half a minute. The lettering is Yellowtail (Apache License 2.0).
