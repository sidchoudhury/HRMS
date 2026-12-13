// Vercel build (Build Output API v3): static front end + one serverless function for /api, like the ERP project.
import { execSync } from 'node:child_process';
import { build } from 'esbuild';
import fs from 'node:fs';

const OUT = '.vercel/output';
fs.rmSync(OUT, { recursive: true, force: true });
execSync('npx vite build', { stdio: 'inherit' });
fs.mkdirSync(`${OUT}/static`, { recursive: true });
fs.cpSync('dist', `${OUT}/static`, { recursive: true });

const fn = `${OUT}/functions/api.func`;
await build({
  entryPoints: ['server/vercel.ts'], outfile: `${fn}/index.mjs`, bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none',
  external: ['pg-native', 'pg-cloudflare', 'vite'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);" },
});
fs.writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 60, memory: 1024 }, null, 2));
fs.writeFileSync(`${fn}/package.json`, JSON.stringify({ type: 'module' }));
fs.writeFileSync(`${OUT}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '/api/(.*)', dest: '/api' },
    { src: '/(sw\\.js|manifest\\.webmanifest|index\\.html)', headers: { 'cache-control': 'no-cache' }, continue: true },
    { src: '/assets/(.*)', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { handle: 'filesystem' },
    { src: '/(.*)', headers: { 'cache-control': 'no-cache' }, dest: '/index.html' },
  ],
}, null, 2));
console.log('Vercel output ready:', (fs.statSync(`${fn}/index.mjs`).size / 1024).toFixed(0), 'KB function');
