import { decoratePsdLayers, readPsdLayers, writePsd, type PsdText } from '@taperpaint/psd';
import { readFile } from 'node:fs/promises';
import { expect, test, type PaintPage } from './support/fixtures';

/** Text goes to Photoshop and comes from it as text. */

test('text written here is text in a saved PSD, and is written on after that is opened', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.keyboard.press('t');
  await expect(page.getByRole('button', { name: 'Font: Sans' })).toHaveAttribute('aria-busy', 'false');
  await page.mouse.click(300, 200);
  await page.keyboard.type('Big sale');
  await page.mouse.dblclick(320, 200);
  await dispatch(paint, 'text.configure', { font: 'serif', size: 90, underline: true });
  await dispatch(paint, 'color.set', { color: '#d1392b' });
  await page.getByRole('toolbar', { name: 'Text' }).getByRole('button', { name: 'Fill' }).click();
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  // In a frame, and on the same layer.
  await drag(paint, [420, 330], [620, 480]);
  await dispatch(paint, 'text.configure', { size: 30, bold: true, align: 'center', tracking: 0.05, font: 'sans', underline: false });
  await page.keyboard.type('one two three four');
  await page.keyboard.press('Escape');
  await paint.waitSettled();

  const saved = await exportPsd(paint);
  const { nodes } = await readPsdLayers(saved);
  const found = nodes.flatMap(({ text }) => (text ? [text] : []));
  expect(found).toMatchObject([
    {
      text: 'Big sale', align: 'left',
      runs: [
        { length: 3, font: 'Lora-Regular', size: 90, underline: true, color: [209, 57, 43] },
        { length: 5, font: 'Inter-Regular', size: 48, underline: false }
      ]
    },
    { text: 'one two three four', align: 'center', runs: [{ length: 18, font: 'Inter-Bold', size: 30, tracking: 0.05 }] }
  ]);
  expect(found[0]).not.toHaveProperty('frame');
  expect(found[1]!.frame![0]).toBeCloseTo(200);
  // Each is a layer of its own, in a folder that is the layer they were on.
  expect(nodes.find(({ group, name }) => group && name === 'Text')).toBeDefined();

  await openPsdFile(paint, 'sale.psd', saved);
  await page.keyboard.press('t');
  const [left, top] = await onScreen(paint, found[0]!, 0.98, 0.7);
  await page.mouse.click(left, top);
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  const again = (await readPsdLayers(await exportPsd(paint))).nodes.flatMap(({ text }) => (text ? [text] : []));
  expect(again.map(({ text }) => text)).toEqual(['Big sale!', 'one two three four']);
  expect(again[0]!.transform[5]).toBeCloseTo(found[0]!.transform[5], 1);
});

test('text of a Photoshop document keeps its pixels until it is changed, also where it is moved to', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await openPsdFile(paint, 'block.psd', await blockOfText());
  const before = await picture(paint);
  await page.keyboard.press('t');
  await page.mouse.click(...(await onScreen(paint, block, 0.5, 0.5)));
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  expect((await picture(paint)).equals(before)).toBe(true);
  expect(await textLayer(paint)).toMatchObject({ psd: { content: 'text', text: { text: 'Hi' } } });

  // Moved, it is still text, as Photoshop drew it.
  await dispatch(paint, 'transform.toggle');
  await paint.waitSettled();
  const [x, y] = await onScreen(paint, block, 0.5, 0.5);
  await drag(paint, [x, y], [x + 60, y + 10]);
  await dispatch(paint, 'transform.confirm');
  await paint.waitSettled();
  const moved = await textLayer(paint);
  expect(moved).toMatchObject({ psd: { content: 'text', placed: true } });
  const { nodes } = await readPsdLayers(await exportPsd(paint));
  const node = nodes.find(({ content }) => content === 'text')!;
  expect(node.text!.transform[4]).toBeGreaterThan(block.transform[4]);
  expect(node.left - 40).toBeCloseTo(node.text!.transform[4] - block.transform[4]);
  expect([...node.pixels.subarray(0, 4)]).toEqual([200, 30, 60, 255]);

  // With the first letter it is a shape, and nothing is left of the old pixels.
  await page.keyboard.press('t');
  await page.mouse.click(...(await onScreen(paint, node.text!, 0.9, 0.5)));
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type('gh');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  const layer = await textLayer(paint);
  expect(layer).toMatchObject({ shapes: [{ geometry: { text: 'High', font: 'sans', bold: true } }] });
  expect(layer!.psd?.content).toBeUndefined();
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await textLayer(paint)).toEqual(moved);
});

const block: PsdText = {
  text: 'Hi', align: 'left', transform: [1, 0, 0, 1, 40, 100], bounds: [0, -60, 100, 20], ink: [0, -60, 100, 0],
  runs: [{
    length: 2, font: 'Inter-Bold', size: 80, leading: 96, tracking: 0, color: [0, 0, 0], fauxBold: false, fauxItalic: false,
    underline: false, strikethrough: false
  }]
};

/** A document of 400 × 200 whose text shows as a red block, unlike anything drawn here. */
async function blockOfText(): Promise<Uint8Array> {
  const pixels = new Uint8Array(100 * 60 * 4);
  for (let index = 0; index < pixels.length; index += 4) {
    pixels.set([200, 30, 60, 255], index);
  }

  const flat = await writePsd({
    width: 400, height: 200,
    layers: [{ name: 'Hi', left: 40, top: 40, width: 100, height: 60, pixels, opacity: 1, visible: true, blend: 'normal', clipping: false, transparencyLocked: false }]
  }, new Uint8Array(400 * 200 * 4));
  return decoratePsdLayers(flat, [{ text: block }], undefined, false);
}

/** Where a share of the width and height of `text`'s lines is on the screen, in an opened document. */
async function onScreen({ page }: PaintPage, { transform: [a, b, c, d, e, f], bounds, frame }: PsdText, x: number, y: number): Promise<[number, number]> {
  const [left, top, right, bottom] = frame ? [0, 0, ...frame] : bounds;
  const [px, py] = [left + (right - left) * x, top + (bottom - top) * y];
  const point = { x: a * px + c * py + e, y: b * px + d * py + f };
  return page.evaluate(({ x, y }) => {
    const { camera, canvas } = window.__paintDebug!.getState();
    return [(x - camera.x) * camera.zoom + canvas.width / 2, (y - camera.y) * camera.zoom + canvas.height / 2];
  }, point);
}

async function drag({ page: { mouse } }: PaintPage, from: [number, number], to: [number, number]) {
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
}

async function openPsdFile(paint: PaintPage, name: string, bytes: Uint8Array) {
  const { page } = paint;
  await openFileMenu(paint);
  await page.locator('input[type="file"][accept*="psd"]').setInputFiles({ name, mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(bytes) });
  await expect.poll(async () => (await state(paint)).layers.some(({ psd }) => psd?.content === 'text')).toBe(true);
  await paint.waitSettled();
}

async function exportPsd(paint: PaintPage): Promise<Uint8Array> {
  await openFileMenu(paint);
  const download = paint.page.waitForEvent('download');
  await paint.page.getByRole('menuitem', { name: 'Export layers' }).click();
  return readFile(await (await download).path());
}

async function openFileMenu({ page }: PaintPage) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'File', exact: true }).click();
}

async function textLayer(paint: PaintPage) {
  return (await state(paint)).layers.find(({ name }) => name === 'Hi');
}

async function picture({ page }: PaintPage) {
  return Buffer.from(await page.evaluate(async () => (await window.__paintDebug!.readComposedPixels()).data), 'base64');
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
