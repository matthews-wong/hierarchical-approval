import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string): string => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    // The examples import the built package; point them at the sources so
    // tests/integration/examples.test.ts runs without a build.
    alias: [
      { find: /^(?:\.\.\/)+dist\/(.*)\.js$/, replacement: src('$1') },
      { find: 'hierarchical-approval/adapters/memory', replacement: src('adapters/MemoryAdapter.ts') },
      { find: /^hierarchical-approval$/, replacement: src('index.ts') },
    ],
  },
  test: {
    globals: true,
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**'],
      exclude: ['src/index.ts'],
    },
  },
});
