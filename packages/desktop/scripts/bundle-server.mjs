import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..', '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'packages', 'server', 'dist', 'index.js');
const OUT_FILE = path.join(DESKTOP_DIR, 'bundle', 'server.mjs');

if (!fs.existsSync(SERVER_ENTRY)) {
  console.error(`[bundle-server] Missing ${SERVER_ENTRY}. Run "npm run build" first.`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });

await esbuild.build({
  entryPoints: [SERVER_ENTRY],
  outfile: OUT_FILE,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'bundle',
  external: ['node:*'],
  banner: {
    js: [
      "import { createRequire as __lioraCreateRequire } from 'node:module';",
      'const require = __lioraCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  logLevel: 'info',
});

const stat = fs.statSync(OUT_FILE);
console.log(`[bundle-server] Bundled ${OUT_FILE} (${(stat.size / 1024).toFixed(1)} KB)`);
