// Static server (no dependencies): precompressed .br/.gz, ETag/304. Serves the repo root so hero.html can read ../../content/site-content.json.
//   node _lab/hero/serve.mjs  -> http://localhost:5179/_lab/hero/hero.html
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../tools/serve-lib.mjs';
startServer({ root: join(dirname(fileURLToPath(import.meta.url)), '..', '..'), port: Number(process.env.PORT || 5179), redirectTo: '/_lab/hero/hero.html', indexFile: 'hero.html', label: 'hero' });
