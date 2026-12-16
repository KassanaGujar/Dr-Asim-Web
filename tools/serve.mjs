// Static server for the finished site root (port 5190), using the lab's Vercel-like server lib.   node tools/serve.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../_lab/tools/serve-lib.mjs';
startServer({ root: join(dirname(fileURLToPath(import.meta.url)), '..'), port: Number(process.env.PORT || 5190), label: 'site' });
