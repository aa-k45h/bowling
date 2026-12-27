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

## Visual effects

Press **Visuals** (or V) during a game for a switch per effect, a before/after button and the frame rate. None of them touch the physics, controls or scoring.

| Effect | What it does here |
|---|---|
| Surface noise | Grain, wear and tone on wood, paint, carpet and pins; each lane's boards are shuffled so the texture does not repeat |
| Normal maps | Fine relief on walls, wood, gutters, ball and pins, without extra geometry |
| Roughness | Shiny and matte patches on surfaces, smudges on the ball |
| Contact shade (AO) | Occlusion baked in Blender for the hall, plus shade under every pin |
| HDR room light | The alley's own lamps light the ball and pins and glint off surfaces. There is no sky indoors |
| Soft shadows | Softer PCF shadows that follow the ball, then the pins |
| Particles | Only on release, pin hits and gutter drops |
| Motion blur | Only when the camera or ball moves fast; the ball and all text stay sharp |
| Colour grade | Light contrast, a little colour and a vignette |
| Floor reflection | The polished floor the game has always had. It draws the alley twice, so it is the first thing to turn off on a slow device |

Motion blur and particles switch themselves off if the frame rate stays under 45. They also start off when the device asks for reduced motion.

## How it is put together

- `src/physics.js`: the lane, ball, pins and pin-setting machine, on Rapier. No graphics, so tests can run it.
- `src/scoring.js`: the rules. A game is only a list of rolls; the scoresheet is worked out from it.
- `src/scene.js`: Three.js view of the alley, floor reflections and camera.
- `src/effects.js`, `src/panel.js`: the optional visual effects and their switches.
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

Then bake the contact shading, which reads the model that script wrote:

```bash
python tools/blender/bake_ao.py
```

Add `--quick` to the first script for a rough bake in about half a minute. The lettering is Yellowtail (Apache License 2.0).
