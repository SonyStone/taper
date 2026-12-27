import { fileURLToPath } from 'node:url';
import typegpu from 'unplugin-typegpu/vite';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

/**
 * Feature tests run in Node by default; component tests opt into jsdom with a `@vitest-environment jsdom` docblock.
 * Runtime, renderer and ABR engine tests live in `@taperpaint/core`, `@taperpaint/abr-paint` and `@taperpaint/abr-brush`.
 */
export default defineConfig({
  plugins: [solid(), typegpu()],
  resolve: { conditions: ['development', 'browser'] },
  test: {
    environment: 'node',
    setupFiles: [fileURLToPath(import.meta.resolve('@testing-library/jest-dom/vitest')), './tests/unit/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}']
  }
});
