// The standalone build: `npm run dev` / `npm run build` from this folder
// serves or bundles the experiment by itself, from index.html. The site this
// lives in doesn't use this file; it bundles src/index.js with its own config.

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative asset paths, so the build can be dropped under any path.
  base: './',
  plugins: [react()],
  server: { port: 5183 },
  preview: { port: 5183 },
  build: { outDir: 'dist' },
});
