import { defineConfig } from '@playwright/test';
import { webGpuSwitches } from './scripts/browser/webGpu.mjs';

/**
 * Checks that search for the unexpected, take minutes or cover the developer tools rather than the editor. They run
 * apart from the core suite, before a release or on request: `pnpm verify release`, or a spec by its name.
 */
const extended = /(?:blackbox|devtools-mcp|gremlin-fuzzer|long-session|pen-latency|ui-monkey|ux-scenarios)\.spec\.ts$/;

export default defineConfig({
  globalSetup: './scripts/browser/server.mjs',
  testDir: 'tests/e2e',
  projects: [
    { name: 'core', testIgnore: extended },
    { name: 'extended', testMatch: extended }
  ],
  fullyParallel: false,
  // One browser at a time keeps a laptop usable. A machine set aside for checks takes several.
  workers: Number(process.env.PAINT_E2E_WORKERS ?? 1),
  retries: 0,
  timeout: 90_000,
  // Waits end as soon as they are met. On a busy machine the first GPU frame can take more than the default 5 seconds.
  expect: { timeout: 20_000 },
  reporter: [['./scripts/browser/deadlineReporter.mjs'], ['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL: process.env.PAINT_URL,
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    actionTimeout: 15_000,
    launchOptions: {
      args: webGpuSwitches
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  }
});
