import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
  },
  resolve: {
    alias: {
      '~': path.resolve(__dirname, './src'),
    },
    // Mirrors `vite.config.js`: the linked snap packages resolve React and the
    // json-render context from their own `node_modules` otherwise, and a
    // second copy of either breaks the renderer under test in a way that has
    // nothing to do with the code being tested.
    dedupe: [
      'react',
      'react-dom',
      '@json-render/core',
      '@json-render/react',
      '@neynar/ui',
      'zod',
    ],
  },
});
