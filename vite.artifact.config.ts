// Builds the single-page artifact preview: the server code is bundled into the page with browser shims.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const s = (f: string) => path.resolve(import.meta.dirname, 'artifact/shims', f);
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { 'node:sqlite': s('sqlite.ts'), 'node:fs': s('fs.ts'), 'node:path': s('path.ts'), 'node:crypto': s('crypto.ts'), express: s('express.ts'), nodemailer: s('stubs.ts'), '@google/genai': s('stubs.ts') } },
  build: { outDir: 'dist-artifact', chunkSizeWarningLimit: 5000, rollupOptions: { input: 'artifact.html' } },
});
