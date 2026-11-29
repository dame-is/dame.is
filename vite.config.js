import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectSkyBoot } from './src/lib/skyBoot.js';
import { effectiveSkyTuning } from './src/lib/skyTuning.js';
import { BUILT_IN_EXPERIMENTS, demoImagePath } from './src/lib/experiments.js';

// Build identity for the auto-update watcher (see src/hooks/useAutoUpdate.js).
//
// Keyed on the git commit so a content-only rebuild — the 6-hour PDS-refresh
// cron fires the deploy hook without a code change — keeps the same id and
// never reloads anyone. Only an actual code change ships a new id. Falls back
// to build time when git isn't available (e.g. a source tarball) so the id is
// still unique.
function getBuildInfo() {
  const commit =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    (() => {
      try {
        return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
      } catch {
        return '';
      }
    })();
  return {
    id: commit ? commit.slice(0, 12) : `t${Date.now()}`,
    commit: commit || 'unknown',
    builtAt: new Date().toISOString(),
  };
}

const BUILD = getBuildInfo();

// The nav menu's is.dame.nav/self snapshot, baked into the bundle so the menu's
// first render is already the owner's list (see src/hooks/useNavRoutes.js).
// scripts/prefetch.mjs writes it before `vite build` runs. The app used to
// fetch the same file at runtime, which left the built-in routes on screen for
// the half second that took and then reshuffled them, under any tap that
// landed in it. Null with no snapshot (dev without a prefetch,
// `build:offline`), and the app falls back to that runtime fetch.
function readNavSeed() {
  try {
    const path = fileURLToPath(new URL('./public/data/nav.json', import.meta.url));
    const snap = JSON.parse(readFileSync(path, 'utf8'));
    return snap?.value ? snap : null;
  } catch {
    return null;
  }
}

// The raw is.dame.sky/self record, baked in so the mark's first render already
// knows whether the owner has hidden it (useTheme's SKY_SEED). The tuning
// itself reaches the bundle through `virtual:sky-tuning` (skyBootPaint below).
// Null with no snapshot or an empty record, and the app falls back to the
// runtime fetch.
function readSkySeed() {
  try {
    const path = fileURLToPath(new URL('./public/data/sky.json', import.meta.url));
    const snap = JSON.parse(readFileSync(path, 'utf8'));
    return snap?.value ? snap : null;
  } catch {
    return null;
  }
}

const SKY_SEED = readSkySeed();

// Emit dist/version.json (matching the baked-in build id) so the running app
// can poll it and detect when a newer build has been deployed. Written in
// closeBundle — after Vite copies public/ into the output — so nothing
// clobbers it.
function emitVersionJson() {
  let outDir = 'dist';
  return {
    name: 'dame-emit-version-json',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const body = JSON.stringify(
        { id: BUILD.id, commit: BUILD.commit, builtAt: BUILD.builtAt },
        null,
        2,
      );
      writeFileSync(resolve(outDir, 'version.json'), body + '\n', 'utf8');
    },
  };
}

// The owner's is.dame.sky tuning as `npm run build` prefetched it, read once
// here for both sides of the first paint: index.html's sky boot table (see
// src/lib/skyBoot.js), and `virtual:sky-tuning`, which main.jsx installs
// before the bundle's first paint. One reading, so the colour the page boots
// in is the colour the bundle then paints, and only the normalised tuning
// ships rather than the raw record. Read on every request, so a dev server
// picks up a fresh prefetch without a restart. No snapshot (a fresh clone, a
// `build:offline`) means no tuning on either side: the built-in palette.
const SKY_TUNING_ID = 'virtual:sky-tuning';
const RESOLVED_SKY_TUNING_ID = '\0' + SKY_TUNING_ID;

function skyBootPaint() {
  let snapshot = resolve(process.cwd(), 'public/data/sky.json');
  const readTuning = () =>
    existsSync(snapshot)
      ? effectiveSkyTuning(JSON.parse(readFileSync(snapshot, 'utf8')))
      : null;
  return {
    name: 'dame-sky-boot-paint',
    configResolved(config) {
      snapshot = resolve(config.root, 'public/data/sky.json');
    },
    resolveId(id) {
      return id === SKY_TUNING_ID ? RESOLVED_SKY_TUNING_ID : null;
    },
    load(id) {
      if (id !== RESOLVED_SKY_TUNING_ID) return null;
      this.addWatchFile(snapshot);
      return `export default ${JSON.stringify(readTuning())};`;
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return injectSkyBoot(html, readTuning());
      },
    },
  };
}

// Each built-in experiment's share image: `og.jpg` in its package, offered as
// `@dame-is/<name>/og.jpg`, served where the site names it
// (demoImagePath: /data/experiments/<name>.jpg). Emitted into the build and
// answered by the dev server, so the address works in both. A package that
// doesn't ship one yet is skipped with a warning; src/lib/experiments.test.js
// is what insists on it.
function experimentShareImages() {
  const requireHere = createRequire(import.meta.url);
  const images = BUILT_IN_EXPERIMENTS.flatMap(({ name }) => {
    try {
      return [{ url: demoImagePath(name), file: requireHere.resolve(`@dame-is/${name}/og.jpg`) }];
    } catch {
      console.warn(`[experiments] @dame-is/${name} has no og.jpg; its demo has no share image.`);
      return [];
    }
  });
  return {
    name: 'dame-experiment-share-images',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const image = images.find((i) => i.url === String(req.url || '').split('?')[0]);
        if (!image) return next();
        res.setHeader('content-type', 'image/jpeg');
        res.end(readFileSync(image.file));
      });
    },
    generateBundle() {
      for (const image of images) {
        this.emitFile({
          type: 'asset',
          fileName: image.url.slice(1),
          source: readFileSync(image.file),
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), emitVersionJson(), skyBootPaint(), experimentShareImages()],
  server: {
    port: 5173,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  define: {
    __BUILD_ID__: JSON.stringify(BUILD.id),
    __COMMIT_SHA__: JSON.stringify(BUILD.commit),
    __BUILD_TIME__: JSON.stringify(BUILD.builtAt),
    __NAV_SEED__: JSON.stringify(readNavSeed()),
    __SKY_SEED__: JSON.stringify(SKY_SEED),
  },
});
