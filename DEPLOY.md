# Deploying the Dr. Sumreen Asim site (Vercel, static, no build step)

The repo root is the site. Vercel serves it as is (`vercel.json`: `cleanUrls`, headers). Framework preset **Other**, build command empty, output directory empty.
Everything uses relative paths, so the site works on any domain (`*.vercel.app` or a custom one).

## 1. Connect a custom domain
1. Vercel dashboard > the project > **Settings > Domains > Add** and type the domain (for example `drsumreenasim.com`). Add the `www.` variant too and pick which one is primary (the other redirects).
2. At the domain registrar / DNS host add the records Vercel shows:
   - apex (`drsumreenasim.com`): **A** record `76.76.21.21`
   - `www`: **CNAME** `cname.vercel-dns.com`
   - (or delegate to Vercel by switching the nameservers to `ns1.vercel-dns.com` / `ns2.vercel-dns.com`; then Vercel manages the records.)
   Vercel shows the exact current values on the Domains page; use those if they differ. The certificate is issued automatically once DNS resolves (minutes to a few hours).
3. Tell the search/share tags about the domain (next section), redeploy.

## 2. Where the canonical domain is set
One command rewrites every place that needs an absolute URL (the `<!-- seo:begin -->` block in `index.html`: canonical, `og:url`, `og:image`, `twitter:image`, plus `robots.txt` and `sitemap.xml`):

    node tools/set-domain.mjs www.drsumreenasim.com

Until it is run, `index.html` uses relative values (valid on any domain), and `sitemap.xml` / `robots.txt` contain the placeholder `YOUR-DOMAIN`. Then run `node tools/build-index.mjs`: it keeps the domain (currently www.sumreenasim.com) and rewrites the structured data, `sitemap.xml` and `llms.txt` with it. Then submit `https://<domain>/sitemap.xml` in Google Search Console.
The contact e-mail lives in `_lab/journey/journey.json` (`contact`) and flows into `journey/journey.json` and the page via the build steps below.

## 3. What ships
`index.html`, `404.html`, `site.css`, `site.js`, `sw.js`, `sw-register.js`, `robots.txt`, `sitemap.xml`, `favicon.svg`, `og-image.jpg`, `content/site-content.json`, `/hero`, `/journey` (journey scripts, `frames/`, `live3d/`).
`.vercelignore` keeps everything else out (`_lab`, `_archive`, `tools`, `docs`, `.br/.gz`, the raw copy `content/site-copy-raw.md`, the plate `.webp` sequences in `live_src/`, `wind/`). `.gitignore` keeps the heavy lab data out of git.
Vercel compresses text types (html, css, js, json) by itself. Check after the first deploy (`curl -sI -H "accept-encoding: br" <url>/journey/live3d/dist/lavender/<file>.glb`) that `.glb`/`.bin` come back with a `content-encoding`; if not, they are sent raw (~4.5 MB glb for lavender instead of 0.66 MB) and the live3d owner should switch them to a gzip + `DecompressionStream` or meshopt path.

## 4. Caching (vercel.json)
- 1 day + stale-while-revalidate: `journey/frames/**` (the player also appends `?v=<version>` from `journey/journey.json`); manifests revalidate every time. Immutable 1 year: `live3d/dist/**/<name>.<8 hex>.<ext>` (content-hashed); `realm.json` revalidates. Patterns use Vercel path syntax (no regex lookarounds or `(?:` groups, which Vercel rejects).
- revalidate every time: html, `journey.json`, all `manifest.json`/`live.json`, `live3d/realms.json`, `dist/*/realm.json`, `sw.js`, `site.js/css`, hero/journey scripts
- one day / one week: hero images, three.js vendor files, favicon, og image
- security: `nosniff`, strict referrer policy, `X-Frame-Options`, `Permissions-Policy`.

## 5. Service worker
`sw.js` is served from the site root, so its scope is `/` (registered by `sw-register.js`; on localhost only with `?sw=1`). Heavy assets (frames, live3d dist, images) are cache-first, code is stale-while-revalidate, `realms.json`/`realm.json` network-first. The cache name contains the content version stamped by `tools/assemble.mjs`, so a new frame/asset build drops the old cache automatically.

## 6. Rebuilding assets
Source of truth for the pieces is `_lab/`. After changing anything there:

    node tools/assemble.mjs        # copies only runtime files to /hero and /journey, stamps version into journey.json and sw.js, prunes stale files
    node tools/build-index.mjs     # regenerates index.html (live shell + the full-text static page) from content/site-content.json
    node tools/set-domain.mjs <domain>   # re-apply the canonical domain

- **Live realm (three.js)**: export from Godot to `_lab/journey/live3d/realms/<id>/`, then `node _lab/journey/live3d/tools/build-realm.mjs <id>` (writes hashed `dist/<id>/` and `realms.json`). A realm listed in `realms.json` is drawn live when the device tier allows; every other realm uses plates.
- **Plates (frame sequences)**: per realm `frames/<id>/d.ivf` (VP9, 1600x900, GOP 12) and `p.ivf` (720x1280), `fb/d|p/fNNNN.webp` (every 4th frame, used when WebCodecs VP9 is missing and for the static page), `manifest.json` (codec string, sizes, holdStart) and `live_src/live.json` (camera and butterfly paths). Encode with ffmpeg `libvpx-vp9` to IVF matching the manifest; then update `manifest.json` bytes. The text/section copy never lives in the frames.
- **Pre-compression** (only for self-hosting / the local server): `node _lab/tools/precompress.mjs _lab/hero _lab/journey`. Not needed on Vercel, and the `.br/.gz` files are never deployed.
- **Copy**: edit `content/site-content.json` (never `site-copy-raw.md`), then `node tools/build-index.mjs`.

## 7. Local check
    node tools/serve.mjs                       # http://localhost:5190/
    node tools/e2e.mjs desk                    # 1440x900 walk: hero, punch, six stations, read-more, loop; screenshots in _shots/
    node tools/e2e.mjs phone                   # 390x844
    REDUCE=1 node tools/e2e.mjs desk           # static (reduced-motion) version
    NET=10m MODE=perf node tools/e2e.mjs desk  # first paint / preload at 10 Mbps
Query switches: `?static` (force the readable page), `?motion` (force live), `?plates` (no live world), `?debug`.
