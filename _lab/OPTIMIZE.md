# Load + render optimization (hero, journey, live3d)

Measured with `node _lab/tools/loadperf.mjs <hero|journey|live|live3d> <load|warm|frames> <none|10m|4m> <cpu 1|4> <out>` (headless Chrome over CDP, GTX 1660 Ti, 1440x900 DPR 1).
Raw JSON in `_lab/_perf_opt/before_*.json` / `after_*.json`. "Before" = the untouched files served by the old serve.mjs from a snapshot copy (current plates + live.json); "after" = this tree served by the new serve.mjs.
Network profiles: 10m = 10 Mbps / 40 ms, 4m = 4 Mbps / 150 ms (CDP throttling). cold = empty cache. `ready` = first usable picture (hero painting drawn / journey loader gone / live frame 2). `preloaded` = whole journey in cache.
Headless GPU: the `none` rows carry ~2 s of Chrome start-up that is identical before and after; compare rows, not absolutes.

## Load (cold)
| page | net | ready before -> after | preloaded before -> after | wire MB before -> after |
|---|---|---|---|---|
| hero | none / 10m / 4m | 2.2 / 3.0 / 4.0 s -> 2.5 / 2.6 / 2.7 s | n/a -> whole first-realm warm-up 2.6 / 15.5 / 37.7 s | 0.68 -> 0.63 (+14.7 MB low-priority prefetch of realm 1 after the painting is shown) |
| journey (plates, default today) | none / 10m / 4m | 14.1 / 88 / 155 s -> 5.9 / 16.7 / 37.2 s | 2.4 / 101 / 179 s -> 3.4 / 75 / 192 s | 85.5 -> 85.3 |
| live3d (lavender only) | none / 10m / 4m | 1.8 / 10.8 / 24.2 s -> 2.0 / 4.8 / 8.6 s | n/a | 10.65 -> 2.94 (js 2.37 -> 0.37, glb 5.47 -> 0.83, bin 2.0 -> 0.95) |
| journey `?live` (live world, new) | none / 10m / 4m | n/a (was not wired) -> 3.4 / 5.8 / 11.4 s | -> 3.5 / 5.9 / 11.7 s (all built realms) | 3.15 |

Repeat visit (service worker, `?sw=1`, 10m): hero ready 3.3 s -> 0.34 s (0 bytes), live3d 10.6 s -> 0.57 s (0 B), journey `?live` 1.6 s (0 B).
Whole journey on the live path: lavender is 2.66 MB brotli (from 8.27 MB raw); six realms of that size = ~16 MB = ~13 s at 10 Mbps, ~32 s at 4 Mbps. Plates remain 82.6 MB (66 s at 10 Mbps).

## Frame time (rAF delta, vsync and frame-rate limit OFF so it is real main-thread cost; p50 / p95 / p99 ms)
| page | cpu | idle before -> after | scroll before -> after |
|---|---|---|---|
| hero | 1x / 4x | 0.5/0.9/1.4 -> 0.5/0.7/1.3 ; 4.4/5.5/6.2 -> 3.9/5.2/5.9 | 0.8/1.6/2.3 -> 0.8/1.4/2.6 ; 5.9/7.6/9.7 -> 5.4/7.5/8.7 |
| live3d | 1x | 0.7/2.8/11.5 -> 0.6/1.0/6.1 | 1.7/8.6/16 -> 1.1/4.8/7.8 |
| live3d | 4x | 5.2/8.7/13.5 -> see journey ?live | 8.0/11.8/15.6 -> see journey ?live |
| journey ?live | 1x / 4x | - -> 0.9/1.4/4.3 ; 7.4/9.1/9.7 (pixel ratio adapted 1.25 -> 0.6) | - -> 2.1/4.5/12.6 ; 12.5/18.7/30.6 |
| journey plates | 1x | 0.6/0.9/1.4 -> 0.5/0.8/1.4 | 1.2/4.1/102 -> 1.4/13/210 (run-to-run noise: 4-13 p95; unchanged code path, see below) |
Caveat: uncapped rAF measures CPU / submission cost, GPU work is async; the GPU side is handled by the tier + adaptive pixel ratio (live3d ran 144 fps on this GPU before, still does).

## What was done (decisions, measured impact)
1. **Server** (`tools/serve-lib.mjs`, used by both serve.mjs): Accept-Encoding aware precompressed `.br`/`.gz` (+ in-memory brotli for anything else), ETag/304, `immutable` for content-hashed names, SWR for the rest, no-cache for html/config, range requests. Vercel does the same for static files. `tools/precompress.mjs` writes the siblings. three.js 2.1 MB -> 0.37 MB (wire js 2.37 -> 0.37 MB).
2. **Per-realm pipeline** `live3d/tools/build-realm.mjs <id...>` -> `live3d/dist/<id>/` (hashed names, `realm.json` map, `.br/.gz`) + `live3d/realms.json`. Pure node, no encoder needed: glb drops unused TANGENT, NORMAL int8 / COLOR uint8 / UV uint16 normalized (KHR_mesh_quantization), POSITION mantissa-truncated (3e-5 rel) so brotli bites; float instance tables likewise; light-map range precomputed (no main-thread getImageData); half-size ground/sky textures for the low tier. lavender 8.27 MB -> 2.66 MB wire (static.glb 4.53 -> 0.66, plants.glb 0.94 -> 0.17, instances 0.52 -> 0.12). Not done: meshopt/KTX2 (decoder exists in vendor jsm, no encoder on disk; ground_color.webp already 0.41 MB) -- revisit when an encoder is available.
3. **Loader order** (live3d): critical set (manifest, route, terrain glb, sky, ground) at high priority and plants (instances, near lavender, plants.glb) in parallel; first frame waits max 500 ms for plants; fetches memoised so `prefetch(id)` (low priority, idle) warms later realms; `compileAsync` + one `initTexture` per frame before the first render; `decode off-thread` already via createImageBitmap. journey.js: first-realm plate bytes get the whole pipe, VP9 files two at a time nearest realm first (reveal 88 s -> 16.7 s at 10 Mbps); plates path untouched otherwise; live module is only fetched when capable.
4. **First paint**: hero gets a 218-byte inline blurred plate (LQIP) behind the canvas, preload of the exact plate/mask/asim files from an inline head script, async web-font in journey, preload hints, service worker (`_lab/sw.js`, cache-first heavy assets / SWR code; on localhost opt-in with `?sw=1`).
5. **Device tiering** (`live3d/tier.js`): ~10-25 ms GPU benchmark + deviceMemory / cores / saveData / touch-small / integrated-GPU hints -> high / mid / low / none (`?tier=` forces). high = reference look (pr 1.25 -> 1.5, 4x MSAA, 420 motes, 14 rays, lavender to 80 m, 5 bloom levels). mid: pr <= 1.25, 2x MSAA, 260 motes, 9 rays, 58 m, 4 bloom levels, LODs x0.8. low: pr <= 1, no MSAA, 120 motes, 4 rays, 38 m, 3 bloom levels, half-size textures, LODs x0.6, 30 fps after 4 s without scroll. none -> plates. Journey asks `LiveWorld.probe()` before loading anything.
6. **Runtime**: adaptive pixel ratio with hysteresis (drop immediately on p90 > 20 ms, climb after 3 calm windows, remember a failed level 25 s, refresh-interval aware; at 4x CPU it settles at 0.6 instead of dropping frames); idle render cap (every 2nd frame after 12 s on mid, 60 s high); no per-frame allocation in instance culling (`subarray` per instance removed) and mote selection; bloom depth by tier; hero renders at DPR 1 on weak devices.
7. **Plate fallback**: left as is. Existing VP9 (82.6 MB desktop) fits the 1-2 min budget at 10 Mbps (75 s). Re-encoding was not applied (would be generation loss on real frames).

## Visual check
`live3d/_shots/optB_*` (before) vs `optA_*` (after, `?tier=high`) at p 0.15 / 0.5 / 0.9, same time and pixel ratio: mean abs diff 0.2-1.6 / 255 per channel (UV/normal/colour quantization, wind phase), look identical when read. `tierlow_p0.500.png` / `tiermid_p0.500.png` show the degraded tiers (softer ground, fewer motes and rays).

## Remaining bottlenecks
- Plates path scroll stalls (p99 100-260 ms, max seconds) are pre-existing: VP9 GOP decode + bitmap hand-off; plates are now only the fallback.
- Only lavender has a live realm, so the journey stays on plates by default (`?live` forces live for lavender; other realms need converting and `build-realm.mjs`). Building a second realm in the background would clobber the global light/sun uniforms (shaders.js `S`): make them per-realm before prefetch-building.
- Realm build is still one synchronous chunk (~tens of ms); texture upload is spread but geometry decode of lav_near.bin is on the main thread (move to a worker / keep int16 on GPU).
- Instance culling is a CPU loop over all instances when the camera moves; a spatial grid would cut it for bigger realms.
- Real GPU time is not measured (needs timer queries); tier thresholds were calibrated on one GPU (1660 Ti ~1 ms bench), not validated on real iGPUs/phones.
- Tooling: loadperf 'none' rows include ~2 s Chrome start-up.

## Look pass (lavender, live3d) - procedural spike cards, AgX, DoF
- Lavender is now 3 procedural spike-card bushes x 3 LODs (`makeSpikeBush` in live3d.js: ~2.0k / 0.9k / 0.15k tris, dithered cross-fade bands, hero clumps merged into the same lists, 9 lavender draw calls). `lav_near.bin` and the old lod2/lod3 meshes are no longer loaded (build-realm skips lav_near.bin, ignores .br/.gz siblings): lavender wire 2.66 -> 1.83 MB. Light, shadow lookup, mote glow and fog for these cards are per vertex (SPIKE_VS); the fragment shader only draws the floret whorls.
- post.js: AgX tone map like Godot (sky backdrop, alpha 0, stays pass-through), depth-of-field pass from a resolved depth texture, only during the hold (p > ~0.75), tier `dof` 2 / 1 / 0 (high / mid / low). All programs (scene + post) are compiled against the HDR target before the first frame.
- Tools: `tools/look.mjs <tag>` (region colour stats vs Godot + side-by-side sheets), `tools/perf-live.mjs [query]` (frame() CPU ms + GPU timer query, syncs each frame so the uncapped-rAF flood does not distort it). Tier high, 1440x900, pr 1.25: CPU p50/p95/p99 0.7/1.1/1.4 ms, GPU p95 7.0 ms, 29 draw calls, ~0.99 M tris max.
