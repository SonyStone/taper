import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionChromeArgs } from './productionChrome.mjs';

/**
 * Replays an update of the production build in Chrome: the same address first serves the build as release 1, then as
 * release 2. A page in use must stay as it is until it is left; then it must come back as the new release with the
 * drawing and its undo history. A page opened after the release must change by itself. Run after `vite build`.
 */
const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
const types = {
  '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.txt': 'text/plain',
  '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2'
};
let release = 1;
const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    const body = await serve(file);
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    response.end(body);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
  }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch({ channel: 'chrome', args: productionChromeArgs });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Playwright keeps every page visible, so the test hides one as the browser would report it.
  await context.addInitScript(() => {
    let visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { get: () => visibility });
    Object.defineProperty(document, 'hidden', { get: () => visibility === 'hidden' });
    window.setVisibility = (next) => {
      visibility = next;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));

  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await opened(page);
  const undo = page.locator('[data-part-kind="action:undo"] button').first();
  const redo = page.locator('[data-part-kind="action:redo"] button').first();
  await expect(undo).toBeDisabled();
  // A new editor begins with the tool that selects.
  await page.keyboard.press('b');
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 20 });
  await page.mouse.up();
  await expect(undo).toBeEnabled();
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByText('This drawing is open in another tab')).toBeVisible({ timeout: 30_000 });
  await other.evaluate(() => window.setVisibility('hidden'));

  release = 2;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    while (!registration.waiting) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  });
  // Time for a reload that must not happen: both conditions for one are checked as the version arrives.
  await page.waitForTimeout(1000);
  assert.equal(await releaseOf(page), '1', 'The page was reloaded while it was in use.');
  await expect(undo).toBeEnabled();

  await page.keyboard.press('l');
  await page.evaluate(() => window.setVisibility('hidden'));
  await expect.poll(() => releaseOf(page).catch(() => undefined), { timeout: 30_000 }).toBe('2');
  await opened(page);
  assert.equal(await releaseOf(other), '1', 'The hidden tab without the drawing did not wait.');
  // The work goes on with the tool in hand, which a new start would not bring back.
  await expect(page.locator('[data-part-kind="action:lasso"] button').first()).toHaveAttribute('aria-pressed', 'true');
  // The undo history came along: the stroke can be taken back and put again.
  await expect(undo).toBeEnabled({ timeout: 30_000 });
  await undo.click();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect(undo).toBeEnabled();

  // The tab without the drawing follows once it is shown.
  await other.evaluate(() => window.setVisibility('visible'));
  await expect.poll(() => releaseOf(other).catch(() => undefined), { timeout: 30_000 }).toBe('2');
  await expect(other.getByText('This drawing is open in another tab')).toBeVisible({ timeout: 30_000 });
  await other.close();
  await page.close();

  release = 3;
  const late = await context.newPage();
  await late.goto(url);
  await expect.poll(() => releaseOf(late).catch(() => undefined), { timeout: 30_000 }).toBe('3');
  await opened(late);
  await expect(late.locator('[role^="alert"]')).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log('A page in use kept its release until it was left, then updated with its undo history and its tool; a page opened later updated by itself.');
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
}

/** Marks the page with its release, and lets the service worker see another page, as a new build would. */
async function serve(file) {
  const body = await readFile(join(dist, file));
  if (file === 'index.html') {
    return body.toString().replace('<head>', `<head><meta name="release" content="${release}" />`);
  }

  if (file === 'sw.js') {
    const worker = body.toString();
    const next = worker.replace(/(url:"index\.html",revision:")[^"]*/, `$1release-${release}`);
    assert.notEqual(next, worker, 'The service worker does not list index.html.');
    return next;
  }

  return body;
}

function releaseOf(page) {
  return page.evaluate(() => document.querySelector('meta[name="release"]')?.content);
}

/** Waits until the engine has the drawing: the File menu can save it. Counts as a touch of the page. */
async function opened(page) {
  await page.locator('[data-part-kind="action:file"] button').first().click();
  await expect(page.getByRole('menuitem', { name: /Save drawing/ })).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press('Escape');
}
