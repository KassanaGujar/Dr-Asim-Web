# Journey player v3: performance and budgets

Measured with `node tools/perf.mjs` (headless Chrome, GTX 1660 Ti, desk 1440x900 DPR1 at 4x CPU throttle, phone 390x844 DPR3 at 4x), placeholder data, `?nobf` (LiveButterflies off, see below). rAF runs at ~144 Hz in headless, so p50 6.9 ms is the display, not the cost.

| scenario | p95 frame | notes |
|---|---|---|
| desk idle (wind + particles only) | 7.1 ms | own JS cost p95 2.8 ms |
| desk slow / fast / jumps scroll | 229 / 132 / 56 ms | FAIL, see open issues |
| phone idle / slow / fast / jumps | 7.0 / 20.9 / 34.8 / 27.9 ms | portrait variant, lower res |

With `butterflies.js` enabled (its state on this date) desk idle p95 was ~125-190 ms: the cost is inside `LiveButterflies`, not the compositor.

## Architecture (background is pluggable)
- `capable()` in journey.js: if `window.LiveWorld` exists, device memory >= 4 GB, not reduced motion, not a phone (override `?live`, force plates `?plates`), the three.js world (`live3d/`) is the background: `init(#world)`, `loadRealm(id)` (next realm prefetched at p > 0.55), `setProgress(realmId, p)` every frame. The realm swap at the tear is hidden by a light-burst overlay (`#flash`), no crossfade. Any failure falls back to plates.
- Otherwise the WebGL2 plate compositor (`gl.js`) is the fallback: plate + wind + 3D particles + dimension-tear shader, butterflies via `LiveButterflies` seam (`init/setRealm/update/draw`, camera slerped between exported frames).
- Script order in index.html: gl.js, butterflies.js, journey.js. Add the live3d script tag before journey.js.
- Scroll: critically damped (SmoothDamp, 0.12 s); frame index is fractional; two neighbouring plate frames blended in the shader.

## Memory budget (plate fallback, desktop / phone)
Full-res plate ring 22 / 10 slots (5.8 / 3.7 MB each), aux ring 22 / 6 (1.4 MB), low-res proxies of every realm never evicted (512x288 / 288x512, every 4th / 8th frame, plate + aux 256 px), scene targets. Measured GPU ~240-320 MB desktop, ~100 MB phone. Compressed bytes (VP9) stay in the worker: 19 MB desktop total, 7.8 MB phone, plus aux webp ~5 MB (placeholder).

## Preload (coarse to fine)
Fetch order: first realm levels 0-1 (loader shows only this), then level 0 (every 8th) of every realm, then 4th, 2nd, rest (webp sequences); VP9 files are one unit per realm. Proxies are decoded in the worker coarse (8th) then 4th for all realms; full-res frames only around the playhead. Uploads are throttled (<= 2 per frame, 1 full) and happen after worker decode; nothing decodes on the main thread.

## Decisions
- Depth for particles/butterflies comes from a half-res pass of aux G/B (no MRT, no feedback loop). Particles: one VBO, 2 draws (behind/in front of the hero distance), <= 4200 (2100 phone).
- Wind amplitude <= ~3.5 px at 1600 px width, driven by aux R; no aux => no sway. Phone placeholder has no aux (landscape only).
- Tear: expanding wobbling rim centred on the projected hero, warp + chromatic split + rim light + rays; exactly A at u=0 and B at u=1; reversible. Reduced motion uses a plain dissolve.

## Data formats assumed (until Godot exports exist)
`frames/<realm>/live_src/live.json` (LIVE-CONTRACT) plus optional `"files": {"plate": {...}, "aux": {"dir","prefix","digits","ext","count"}}` relative to live_src (1-based file numbers, n files spread linearly over `frames`). Missing plate => manifest VP9 / WebP fallback. `tools/fake-live.mjs` writes placeholder live.json + aux.

## Open issues
- Desktop plate path fails p95 < 16.7 ms while scrolling fast under 4x throttle (main-thread CPU is small, ~9 ms p95; stalls look like bitmap hand-off / GOP decode contention). Not pursued: plates are now the low-end fallback.
- `LiveButterflies` cost (above).
- Aux is ~1 MB per realm (could be lower quality or VP9).
