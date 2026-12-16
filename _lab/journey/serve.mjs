// Static server for the journey prototype (no dependencies): precompressed .br/.gz, ETag/304, immutable caching for hashed names.
// Serves the repo root so the page can read ../../content/site-content.json.
//   node _lab/journey/serve.mjs            -> http://localhost:5178/_lab/journey/
//   PORT=8080 node _lab/journey/serve.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../tools/serve-lib.mjs';
startServer({ root: join(dirname(fileURLToPath(import.meta.url)), '..', '..'), port: Number(process.env.PORT || 5178), redirectTo: '/_lab/journey/', label: 'journey' });
