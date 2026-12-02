# DEEPWAKE: Abyss Circuit

A free 3D underwater racing game that runs in the browser on desktop and phones. Six hydro-racers (you and five rivals)
blast through three closed circuits carved through the ocean: a sunlit reef, a sunken fleet in twilight and a pitch-black
trench glowing with bioluminescence. Everything you see and hear is generated in code: no images, models or audio files.

Play it at https://earlsjs-droid.github.io/deepwake/

## How to play

* Steer in the cross-section of the corridor (left, right, up, down) while the craft rockets along the track.
* Fly through **boost rings** for an instant surge of speed. Collect **pearls** to fill the boost meter.
* Spend boost on the straights, brake into the chicanes, tuck in behind a rival to draft.
* Scraping the corridor wall bleeds speed. Obstacles stall your craft.
* A race is **3 laps** against 5 rivals. Finish inside the medal times on a 3-lap race to earn Bronze, Silver or Gold.
  Best times and medals are kept per circuit on your device.
* Difficulty (Easy, Normal, Hard) changes how fast and how sharp the rivals are.

### Controls

| | Steer | Boost | Brake | Other |
| --- | --- | --- | --- | --- |
| Keyboard | Arrow keys or WASD (up climbs, down dives) | Space | Shift | Esc or P pause, C camera, hold R restart, M mute |
| Touch | Drag on the left side of the screen | BOOST button | BRAKE button | Pause button top right |
| Gamepad | Left stick | A or right trigger | B or left trigger | Start pause, Y camera, hold Back restart |

Settings (title or pause menu): graphics quality (Auto, Low, Medium, High), music and effects volume, mute, invert vertical
steering, reduce motion, touch control size, FPS counter, and a short how-to-play with the controls.

## Run it locally

There is no build step and no dependency to install. Serve this folder with any static file server and open it:

```sh
cd deepwake
python3 -m http.server 8080        # or: npx serve, caddy file-server, nginx ...
# open http://localhost:8080/
```

Opening `index.html` straight from the file system does not work (ES modules and the import map need http). The game uses
only relative URLs, so it works the same from a site root and from a sub-folder such as `/deepwake/`.

Requirements: a browser with WebGL 2 and import-map support (current Chrome, Edge, Firefox; Safari and iOS 16.4 or newer;
Android Chrome). Unsupported browsers get a clear message instead of a blank page.

## Folder map

```
index.html            page shell: canvas, UI roots, import map (three -> vendor/), module preloads, capability check
css/style.css         all UI styling (dark-glass HUD and menus, safe-area aware)
fonts/                self-hosted Saira Condensed and Rajdhani (woff2) with their OFL licences
vendor/three/         three.js r170 plus the few post-processing addons used (MIT)
og.jpg, apple-touch-icon.png   link-preview image and home-screen icon
LICENSES.md           licences and credits
js/
  main.js             boot, state machine (title, loading, grid, countdown, racing, paused, results), settings, test hook
  engine.js           renderer, scene, camera, post chain, main loop, context-loss handling
  world.js            builds and disposes the whole 3D world of one circuit
  events.js           routes race events to audio, UI, effects and camera
  camera.js           spring-arm chase, close and cockpit cameras
  director.js         cinematic cameras for the title attract mode, the grid and the finish
  quality.js          device-aware start tier and adaptive render scale
  bot.js              line-following autopilot (only loaded for ?bot=1 and tests)
  config.js           shared constants and math helpers
  tracks.js           the three circuits: spline control points, medal times, music and biome definitions
  track.js            closed spline with arc-length parameterisation and minimal-twist frames
  terrain.js          seabed height field (pure math)
  course.js           boost rings, pearls, obstacles, start grid and the ideal racing line
  race.js             race simulation entry point (laps, positions, results, events)
  race_physics.js     deterministic craft physics, collisions and event dispatch
  race_ai.js          the five rival drivers
  underwater.js       shared underwater look: fog, caustics, depth absorption, backdrop dome
  post.js             post-processing: bloom, grade, boost streaks, dynamic resolution
  env.js              lights and the environment entry point
  env_seabed.js       seabed mesh and shader
  env_far.js          distant ridges and silhouettes
  env_rays.js         god rays
  env_particles.js    marine snow, plankton and bubbles
  env_vents.js        hydrothermal vents and plumes
  env_util.js         shared helpers for the env modules
  flora.js            coral, kelp, rocks, arches and wrecks entry point
  flora_plan.js       shared placement plan for flora, fauna and vents
  flora_compose.js    per-section composition along the lap
  flora_place.js      placement engine and corridor clearance checks
  flora_occ.js        occupancy queries against the placement plan
  flora_parts.js      procedural variant catalog (coral, kelp, rock, glow flora)
  flora_wreck.js      sunken ships and debris
  flora_geo.js        low-poly geometry toolkit for flora
  fauna.js            fish schools, jellyfish, rays, turtles, sharks, whales, anglerfish, squid
  fauna_geo.js        procedural creature geometry
  fauna_shader.js     GPU animation shaders for fauna
  craft.js            the six racer models, assembly and per-frame update
  craft_models.js     the six racer silhouettes
  craft_geo.js        geometry toolkit for the racers
  craft_mat.js        glossy livery hull material and studio environment map
  craft_exhaust.js    thruster flames and trails (one draw call)
  craft_fx.js         pooled one-shot effects: sparks, ring bursts, pearls, impacts, finish
  guides.js           gameplay guides entry point (rings, pearls, obstacles, lights, gate)
  guides_rings.js     boost rings and chain ribbons
  guides_pearls.js    collectable pearls
  guides_obstacles.js the seven hazard kinds
  guides_models.js    low-poly hazard models
  guides_lights.js    corridor guide lights
  guides_gate.js      start/finish gate and countdown lamps
  guides_util.js      shared helpers for the guides
  ui.js               DOM interface: title, circuit select, settings, loading, HUD, minimap, pause, results
  input.js            keyboard, touch (floating stick and buttons) and gamepad input
  storage.js          localStorage wrapper for settings and best times
  audio.js            procedural WebAudio: entry point and API
  audio_music.js      adaptive generative score
  audio_sfx.js        one-shot sound effects
  audio_engine.js     layered craft engine sound
  audio_dsp.js        envelopes, noise, reverb and other DSP building blocks
```

## Test hook and URL parameters

For automated tests and debugging, `window.__deepwake` is exposed once the page has loaded:

| Member | Meaning |
| --- | --- |
| `ready` / `isReady` | promise / boolean: the first world is built and drawing |
| `state()` | `'boot'`, `'title'`, `'loading'`, `'grid'`, `'countdown'`, `'racing'`, `'paused'`, `'finished'` or `'results'` |
| `startRace({ trackIndex, difficulty, quality, laps, seed })` | promise: build the circuit and put the race on the grid |
| `step(dt, input?, fast?)` | advance simulation, camera and render by a fixed `dt` (switches off the real-time loop) |
| `runFor(seconds, { dt, renderEvery, bot, stopOn })` | promise: many fixed steps, optionally driven by the bot |
| `pause()`, `resume()`, `restart()`, `toTitle()`, `setBot(on)`, `live()` | flow control |
| `stats()` | fps, frame time, draw calls, triangles, geometries, textures, programs, quality tier, render scale |
| `race`, `world`, `ctx`, `engine`, `rig`, `director`, `quality`, `ui`, `audio`, `input`, `storage` | live objects (getters) |
| `build(trackIndex)` | promise: build a circuit's world without starting a race |

URL parameters (all optional):

| Parameter | Effect |
| --- | --- |
| `track=0\|1\|2` | preselect the circuit (shallows, fleet, trench) |
| `diff=easy\|normal\|hard` | preselect the difficulty |
| `q=0\|1\|2` | force the quality tier (low, medium, high) instead of Auto |
| `auto=1` | skip the menus and go straight to the grid |
| `laps=N` | race length (1 to 9; medals only count on 3 laps) |
| `seed=N` | seed for the rivals' randomness (the circuits themselves are fixed) |
| `bot=1` | let the autopilot drive (results are not saved as best times) |
| `manual=1` | no real-time loop; advance only through `step` / `runFor` |
| `touch=1\|0` | force the touch controls on or off |
| `dbg=1` | small performance overlay |
| `pdb=1` | keep the drawing buffer so screenshots of the canvas work |

## Credits

A game by J.S. Earls. Made with [three.js](https://threejs.org/). Fonts: Saira Condensed and Rajdhani (SIL Open Font
License 1.1). See [`LICENSES.md`](LICENSES.md) for the full notices.
