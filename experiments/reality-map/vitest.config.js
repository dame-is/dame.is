import { defineConfig } from 'vitest/config';

// The lattice is plain geometry, so its tests need neither a browser nor the
// React plugin from vite.config.js.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.js'],
  },
});
