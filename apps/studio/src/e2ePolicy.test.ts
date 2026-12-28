import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('keeps end-to-end tests waiting for observable editor state, never for a time', () => {
  const root = fileURLToPath(new URL('../tests/e2e', import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => /\.[cm]?[jt]sx?$/.test(name));
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((name) => readFileSync(join(root, name), 'utf8').includes('waitForTimeout'))).toEqual([]);
});
