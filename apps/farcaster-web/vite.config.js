import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import basicSsl from '@vitejs/plugin-basic-ssl';

const httpsEnabled = process.env.HTTPS !== 'false';

/**
 * `@farcaster/snap` and `@farcaster/snap-compute` are linked from a sibling
 * checkout of the `snap-compute` repo: the Snap Compute (FIP-21) work is not
 * published yet, and it lives on the same `@farcaster/snap` line the rest of
 * the app already used. See this app's README.
 */
const snapComputeRepo = path.resolve(__dirname, '../../../snap-compute');

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    nodePolyfills({
      globals: {
        Buffer: true,
        stream: true,
        process: true,
      },
    }),
    ...(httpsEnabled ? [basicSsl()] : []),
  ],
  resolve: {
    alias: {
      '~': path.resolve(__dirname, './src'),
      /**
       * `nodePolyfills` rewrites every `Buffer` / `process` / `global`
       * reference into an import of one of its shims, resolved relative to the
       * file it rewrote. That works for files inside this app and fails for
       * the linked snap-compute checkout, whose own `node_modules` has never
       * heard of this plugin — `@farcaster/snap-compute` reaches for `Buffer`
       * on its Node-without-`atob` path, which a browser never takes but a
       * bundler still has to resolve. Pinning the shims here points those
       * rewrites at the copy this app already uses.
       */
      'vite-plugin-node-polyfills/shims': path.resolve(
        __dirname,
        'node_modules/vite-plugin-node-polyfills/shims',
      ),
    },
    /**
     * A linked package resolves its own imports from its own `node_modules`,
     * so without this the snap renderer would run against a second copy of
     * React and of the json-render context it reads state through — two
     * providers, one consumer, and hooks that throw on the first render. Every
     * entry here is something whose identity must be shared, not merely its
     * version.
     */
    dedupe: [
      'react',
      'react-dom',
      '@json-render/core',
      '@json-render/react',
      '@neynar/ui',
      'zod',
    ],
  },
  server: {
    https: httpsEnabled,
    fs: {
      // The linked snap-compute checkout lives outside this workspace, so the
      // dev server has to be told it may read from it.
      allow: [path.resolve(__dirname, '../..'), snapComputeRepo],
    },
  },
  build: {
    sourcemap: 'hidden',
    // Match browserslist config: chrome >= 111, edge >= 111, firefox >= 128, safari >= 16.4
    // These browsers all support ES2020 features natively (classes, async/await, spread, etc.)
    target: ['chrome111', 'edge111', 'firefox128', 'safari16.4'],
    rollupOptions: {
      output: {
        manualChunks: {
          // Split heavy vendor libraries into separate chunks
          'vendor-viem': ['viem'],
          'vendor-wagmi': ['wagmi', '@wagmi/core', '@wagmi/connectors'],
          'vendor-solana': ['@solana/web3.js'],
          'vendor-privy': ['@privy-io/react-auth'],
          'vendor-draftjs': [
            'draft-js',
            '@draft-js-plugins/editor',
            '@draft-js-plugins/mention',
            '@draft-js-plugins/emoji',
            '@draft-js-plugins/linkify',
          ],
          'vendor-emoji': [
            'emoji-mart',
            '@emoji-mart/data',
            '@emoji-mart/react',
          ],
          'vendor-charts': ['recharts'],
        },
      },
      plugins: [],
    },
  },
});
