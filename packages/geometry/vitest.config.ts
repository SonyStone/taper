import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Finds a hang. A busy machine takes many times longer over a test than an idle one, so it says nothing of speed.
  test: { environment: 'node', testTimeout: 60_000, include: ['src/**/*.test.ts'] }
});
