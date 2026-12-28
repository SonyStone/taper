import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { webGpuSwitches } from '../../scripts/browser/webGpu.mjs';

/** Checks the main LEGO entry, PWA controls and saved drawing on an isolated dev server. */
const paint = process.env.PAINT_URL;
assert.ok(paint, 'Set PAINT_URL to an isolated Taper dev server');
const output = path.join(os.tmpdir(), 'paint-main-lego');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: webGpuSwitches
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(paint);
  await legoReady(page);
  console.log('PASS LEGO ready');
  await page.mouse.move(550, 430);
  await page.mouse.down();
  await page.mouse.move(750, 430, { steps: 20 });
  await page.mouse.up();
  await inked(page, 650, 430);
  await page.waitForFunction(() => window.__paintDebug);
  await page.evaluate(() => window.__paintDebug.waitSettled());
  await page.reload();
  await legoReady(page);
  await inked(page, 650, 430);
  await page.screenshot({ path: path.join(output, 'main-saved-stroke.png') });
  await openFile(page);
  await page.getByRole('group', { name: 'Taper app' }).waitFor();
  await page.getByLabel('App version').waitFor();
  await page.screenshot({ path: path.join(output, 'main-file-app.png') });
  assert.deepEqual(errors, []);
  console.log(`PASS main entry, saved stroke and File app group. Screenshots: ${output}`);
} finally {
  await browser.close();
}

/** Reads a canvas pixel through a screenshot, including WebGPU output. */
async function inked(page, x, y) {
  const shot = await page.screenshot({ clip: { x: x - 1, y: y - 1, width: 3, height: 3 } });
  const pixel = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(3, 3);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(1, 1, 1, 1).data];
  }, shot.toString('base64'));
  assert.ok(Math.max(...pixel.slice(0, 3)) < 160, `Expected ink at ${x}, ${y}; got ${pixel}`);
}

/** File commands become enabled only when the LEGO document engine is ready. */
async function legoReady(page) {
  await openFile(page);
  await page.waitForFunction(() => window.__paintDebug);
  await page.evaluate(() => window.__paintDebug.waitSettled());
  await page.keyboard.press('Escape');
}

/** Opens the default desktop workspace's File commands. */
async function openFile(page) {
  await page.locator('[data-part-kind="action:file"] button').first().click();
}
