import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { productionChromeArgs } from './productionChrome.mjs';
import { startBrowserServer } from './server.mjs';

const sampleAbr = fileURLToPath(new URL('../../../../tests/fixtures/Basic_3.abr', import.meta.url));
const server = await startBrowserServer({ preview: true });
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', args: productionChromeArgs });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.url);
  await expect(page).toHaveTitle('Taper');
  const manifest = await page.request.get(server.url + '/manifest.webmanifest');
  assert.equal((await manifest.json()).name, 'Taper');
  for (const file of ['notices.txt', 'dependencies.txt']) {
    const response = await page.request.get(server.url + '/' + file);
    assert.ok(response.ok());
    assert.match(await response.text(), /MIT License/i);
  }
  // What the Android app downloads from the site to update itself.
  const editor = await (await page.request.get(server.url + '/editor.json')).json();
  assert.equal(editor.format, 1);
  assert.ok(Date.parse(editor.builtAt));
  for (const [file, { sha256, size }] of Object.entries(editor.files)) {
    const body = await (await page.request.get(server.url + '/' + file)).body();
    assert.deepEqual([createHash('sha256').update(body).digest('hex'), body.length], [sha256, size], file);
  }
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname.slice(1)));
  for (const file of ['index.html', 'pressure.html', ...loaded.filter(name => name.startsWith('assets/'))]) {
    assert.ok(editor.files[file], `editor.json does not list ${file}`);
  }
  await page.locator('[data-part-kind="action:file"] button').first().click();
  await expect(page.getByRole('menuitem', { name: /Save drawing/ })).toBeEnabled().catch(async error => {
    // The item waits for the drawing engine, whose own message names the cause.
    const notices = await page.locator('[role^="alert"]').allInnerTexts();
    throw new Error(`The drawing engine did not start. Taper shows: ${notices.join(' | ') || 'no message'}`, { cause: error });
  });
  await page.keyboard.press('Escape');
  // A new editor begins with the tool that selects; with the brush in hand its part opens the library.
  await page.keyboard.press('b');
  await page.locator('[data-part-kind="action:brushes"] button').first().click();
  await page.getByRole('button', { name: 'Library commands' }).click();
  await page.locator('input[accept=".paintbrush,.abr"]').setInputFiles(sampleAbr);
  const panel = page.locator('[data-brush-panel]');
  await expect(panel.getByRole('button', { name: /Basic_3/ }).first()).toBeVisible({ timeout: 10000 });
  await expect(panel.getByRole('option')).toHaveCount(3);
  await expect(page.locator('[role^="alert"]')).toHaveCount(0);
  assert.equal(await page.evaluate(() => typeof window.__paintDebug), 'undefined');
  assert.deepEqual(errors, []);
  console.log('Production preview opened the editor, enabled Save drawing, and imported an ABR brush pack.');
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
