# Ten Pin

A ten-pin bowling game for the browser, set in a neon alley at night. Play friends on one screen, or one to three computer rivals on easy, medium or hard. Real pin physics, a proper scoresheet, and eight other lanes playing their own games with live scores on the screens overhead. Modelled and lit in Blender.

## Play it locally

It is a static site with no build step, but it has to be served over HTTP:

```bash
npm start
```

Then open http://localhost:8080.

| | Touch or mouse | Keys |
|---|---|---|
| Pick a ball | Tap one on the moving tray | B |
| Place it | Drag the ball, lift to put it down | Left and right, then Enter |
| Aim | The arrows swing; press and hold when they point right | Hold Space |
| Curve | Slide sideways while holding | Left and right while holding |
| Bowl | Let go when the ring shows the power you want | Let go |

The first part of the lane is oiled, so a curved ball slides straight and only hooks near the pins. Going past about 85% power costs accuracy. Balls differ in weight, pace and hook, and the weight is real in the physics. The game in progress is saved in the browser. Sound, music, rules, visual effects, restart and quit are all under **Menu**.

## Visual effects

**Menu**, then **Visual effects** (or V during a game), has a switch per effect, a before/after button and the frame rate. None of them touch the physics, controls or scoring.

| Effect | What it does here |
|---|---|
| Neon glow | Bright neon bleeds light into the picture, and catches the edges of pins and balls |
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

If the frame rate drops below 55 the picture resolution steps down first. Motion blur and particles switch themselves off if it stays under 45. They also start off when the device asks for reduced motion.

## How it is put together

- `src/physics.js`: the lane, ball, pins and pin-setting machine, on Rapier. No graphics, so tests can run it.
- `src/computer.js`: how computer players choose a throw. They bowl on the same physics; a level only sets how steady they are.
- `src/balls.js`, `src/layout.js`: the house balls, and where things stand in the hall.
- `src/scoring.js`: the rules. A game is only a list of rolls; the scoresheet is worked out from it.
- `src/scene.js`: Three.js view of the alley, floor reflections and camera.
- `src/neighbours.js`, `src/screens.js`, `src/tray.js`: the other lanes, the score screens and the ball tray.
- `src/effects.js`, `src/panel.js`: the optional visual effects and their switches.
- `src/main.js`, `src/menu.js`, `src/ui.js`, `src/audio.js`: turns and controls, the menu, the scoresheet and cards, synthesised sound and music.
- `assets/`: built by Blender, do not edit by hand.
- `vendor/`: Three.js 0.187.0 (MIT) and Rapier 0.21.0 (Apache-2.0), unmodified apart from a removed source-map comment.

```bash
npm test
```

`node tools/shot-stats.mjs` prints pin counts over a sweep of shots, which helps when changing the physics. `node tools/level-stats.mjs` plays whole games at each computer level and prints the averages.

The other lanes replay real throws rather than simulating eight more lanes. After changing the physics, record them again:

```bash
node tools/record_throws.mjs
```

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

Add `--quick` to the first script for a rough bake in about half a minute, or `--props` to rebuild only the pins, balls and tray. The lettering is Yellowtail (Apache License 2.0).
