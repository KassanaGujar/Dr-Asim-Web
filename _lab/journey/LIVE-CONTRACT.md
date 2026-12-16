# Live journey: data contract (lead-owned, round 5)

The user's verdict on v1: it felt like "a bunch of overlaid screenshots": crossfades between images, a static scene, flat butterflies. Wanted: the feeling of really travelling through one environment (like eightythree-design.de), the scene alive even when the visitor stops scrolling (wind moving the flowers, random light particles), butterflies with sparkling stardust trails, 60 fps, everything preloaded, a compact download.

## Architecture: pre-rendered world + live layers
1. **World plate**: per-realm frame sequence rendered by Godot WITHOUT butterflies, scrubbed by scroll (smoothed scroll, never jumps).
2. **Aux plate**: the same frames at half size; R = wind weight (0 rigid: path, walls, sky, trunks; up to 1 for thin flower heads; scaled with height on the plant, so tips sway most), G = depth (0 = camera, 1 = far; `g = clamp(log2(1+d)/log2(1+200),0,1)`, d = view distance in metres), B = sky mask (1 = sky/background beyond 200 m). The web shader sways pixels with R (time-based noise, so it moves while idle), parallax-nudges with G, and makes the sky shimmer with B.
3. **Live butterflies**: real 3D butterflies drawn in WebGL with the SAME camera as the plate (camera exported per frame), flapping in real time, hovering when the visitor stops, iridescent where the species is, with stardust trails.
4. **Live particles**: light motes, pollen, dust (stars in space), in 3D with the exported camera so they have true parallax.
5. **Realm-to-realm**: no crossfade. The hero flies into the next world: a short GPU "dimension tear" transition centred on the hero's screen position (light bloom, radial warp, chromatic split, a burst of stardust) carries straight into the first frame of the next realm.

## Files per realm: `frames/<realm>/`
- `manifest.json` (existing fields kept) plus: `"fps"`, `"frames"`, `"plate": {...}` (beauty variant), `"aux": {"dir":"aux/","prefix":"a","digits":4,"ext":"webp","width":800,"height":450}`, `"live": "live.json"`.
- `live.json`:
```json
{
  "frames": 121,
  "camera": {"fov_v": [..per frame, degrees..], "pos": [[x,y,z],...], "quat": [[x,y,z,w],...], "near": 0.05, "far": 400},
  "light": {"dir": [x,y,z], "color": [r,g,b], "ambient": [r,g,b], "rim": [r,g,b]},
  "theme": {"motes": "pollen|fireflies|dust|stars|embers|holo", "mote_color": [r,g,b], "wind": 1.0},
  "butterflies": [
    {"id": "hero", "species": "amethyst", "role": "hero|guide", "scale": 1.0,
     "pos": [[x,y,z],...], "quat": [[x,y,z,w],...],
     "state": [0|1|2,...], "fade": [0..1,...]}
  ],
  "hold": {"start": 0.85, "perch": [x,y,z], "perch_normal": [x,y,z]}
}
```
Godot coordinates (Y up, right-handed, camera looks down -Z) map 1:1 to WebGL view space. Per-frame arrays have exactly `frames` entries. Numbers rounded to 4 decimals. `state`: 0 = flying, 1 = gliding/swooping, 2 = landed (wings open and close slowly). `fade` covers guides that exit and the sunset swoop vanish. `scale` multiplies the species' real wingspan (hero_scale).

## Butterfly models: `frames/_butterflies/`
- `species.json`: `{ "<id>": { "wingspan": m, "body": {"dark":[r,g,b],"hair":[r,g,b]}, "irid": {"amount":0..1,"a":[r,g,b],"b":[r,g,b]}, "sheen":0..1, "trail":[r,g,b] } }`. `trail` = the stardust colour (the species' signature colour, brightened).
- `<id>_upper.webp`, `<id>_under.webp`: wing art with alpha, 1024 px on the long side (512 for phones as `<id>_upper_512.webp`).
- `<id>_wings.json`: the four wing meshes in the butterfly's local space (metres at scale 1): `{"fore_l": {"pos":[...], "uv":[...], "idx":[...], "hinge":[[x,y,z],[x,y,z]]}, "hind_l": {...}}`. The right wings are the mirror (x -> -x). The hinge is the axis along the body the wing rotates around.
- Body: drawn on the web as a simple tapered capsule (thorax + abdomen + head) using the body colours, plus two antennae; no export needed.

## Flap model (web side, so it moves when idle)
- Flying: wing angle = 0.55 + 0.75 * sin(2π * 9 Hz * t + per-butterfly phase) rad, hind lags fore by 0.25 rad; a small body bob.
- Gliding: wings held near 0.25 rad, slight flutter every ~1.5 s.
- Landed: wings slowly open and close (period 3-5 s, between 0.1 and 1.2 rad), occasional antenna twitch.
- Idle hover: when scroll stops, flying butterflies keep flapping and drift ±3 cm on a slow noise path around their exported position.

## Stardust trails (reference: a sparkling green particle ribbon the user sent)
Per butterfly an emitter at the abdomen tip: ~60-120 particles/s, each a soft additive point with a bright core and a 4-point glint on ~15%, size 2-6 px (scaled by distance), lifetime 1.2-2 s, slight downward drift and spread, twinkling. Colour = species `trail`. Visible while flying and gliding; a gentle trickle while landed. Trails exist in world space so they hang in the air as the camera moves.

## Butterfly rendering (round 6: 3D look) and three.js host mode
Wings are cambered shells with a root-to-tip flex wave (hind wing lags fore), skewed flap curve (fast downstroke), glide phases, body bob. Body has thorax/abdomen/head, compound eyes, curled antennae, legs. Wing shader: texture-derived vein/scale micro-normal, fresnel rim, iridescent sheen (scaled by `irid.amount`), moonlight translucency, soft self-glow (always on; `opts.glow`, default 1, 0 = off), faint blob shadow while landed (plane normal = `hold.perch_normal` for the hero, else the butterfly's up). Stardust is softer and per-species (glint chance, size, density follow `irid.amount`/`sheen`). `species.json` and the exit state are unchanged.

`init(gl, opts)` extra options (all optional):
- `three: true`: draw inside a host framebuffer (three.js WebGL2 context). `draw` does NOT clear depth and depth-tests against whatever is bound (butterflies and stardust are occluded by the host's opaque depth). Default false keeps the old behaviour (clears depth, uses its own).
- `linearOut: true`: output linear (tone-mapped) colour instead of gamma-encoded; use when the host's target is linear and encodes sRGB later (EffectComposer/OutputPass).
- `hasDepth: false`: force depth test off if the bound framebuffer has no depth attachment.
- `glow`, `exposure`, `lightDirIsToLight`, `depthFlipY`, `baseUrl`, `lowRes`, `maxParticles` as before.

three.js host (renderer = THREE.WebGLRenderer, WebGL2):
```js
const gl = renderer.getContext();
LiveButterflies.init(gl, { three: true });           // add linearOut:true if rendering to a linear target
LiveButterflies.setRealm(id, liveJson, speciesJson);
// per frame, after the main renderer.render(scene, camera) (same framebuffer, depth still valid):
camera.updateMatrixWorld();
LiveButterflies.update(frameFloat, timeSec, dt, { pos: camera.position.toArray() });
const size = renderer.getDrawingBufferSize(new THREE.Vector2());
LiveButterflies.draw(camera.matrixWorldInverse.elements, camera.projectionMatrix.elements, null, [0, 0, size.x, size.y]);
renderer.resetState();                                // three caches GL state; draw() leaves its documented exit state, but three's own cache must be re-synced
```
Notes: render butterflies last into the same render target; if you use `renderer.autoClear`, call `renderer.autoClear=false` for that pass only. The draw uses texture units 5, 6, 7 and VAO/program 0 internally. Units are world metres, Y up, so scene scale must match the exported camera (1 unit = 1 m).
