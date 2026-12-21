// Builds the single-page artifact preview: the server code is bundled into the page with browser shims.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const s = (f: string) => path.resolve(import.meta.dirname, 'artifact/shims', f);
export default defineConfig({
  base: './',
  // Vite empties process.env in browser builds, so the preview's fixed administrator login is injected here
  define: { __HRMS_BROWSER_PREVIEW__: 'true', 'process.env.PREVIEW_ADMIN_LOGIN': '"true"', 'process.env.ADMIN_EMAIL': '"admin@zkcindia.com"', 'process.env.ADMIN_PASSWORD': '"Admin@123"' },
  plugins: [react(), tailwindcss()],
  resolve: { alias: { 'node:sqlite': s('sqlite.ts'), 'node:fs': s('fs.ts'), 'node:path': s('path.ts'), 'node:crypto': s('crypto.ts'), express: s('express.ts'), nodemailer: s('stubs.ts'), '@google/genai': s('stubs.ts') } },
  build: { outDir: 'dist-artifact', chunkSizeWarningLimit: 5000, rollupOptions: { input: 'artifact.html' } },
});
