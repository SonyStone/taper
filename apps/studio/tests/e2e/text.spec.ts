// Covers: shapes
import { expect, test, type PaintPage } from './support/fixtures';

/** Text is written on the canvas, stays text through a reload, and never gets lost to what is done next. */

test('text is written, chosen, restyled and written on, each in one undo step, and is still text after a reload', async ({ paint }) => {
  await start(paint);
  const { page } = paint;
  await page.mouse.click(420, 200);
  await page.keyboard.type('Bridge, мост');
  await page.keyboard.press('Enter');
  await page.keyboard.type('line two');
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  expect(await texts(paint)).toEqual([]);
  // A press beside it is done with it; the letters stay where they showed.
  await page.mouse.click(800, 500);
  await paint.waitSettled();
  await expect(page.locator('[data-caret]')).toHaveCount(0);
  expect(await texts(paint)).toMatchObject([{ text: 'Bridge, мост\nline two', bold: false }]);
  expect(await ink(paint)).toBeGreaterThan(1000);

  await page.getByRole('toolbar', { name: 'Text' }).getByRole('button', { name: 'Bold' }).click();
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ bold: true }]);

  // On the text a press puts the caret where it lands, here after the last letter.
  await page.mouse.click(700, 260);
  await page.mouse.click(425, 260);
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect.poll(() => shownText(paint)).toBe('Bridge, мост\nline two!');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'Bridge, мост\nline two!', bold: true }]);

  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'Bridge, мост\nline two', bold: false }]);
  await dispatch(paint, 'history.redo');
  await dispatch(paint, 'history.redo');
  await paint.waitSettled();
  const before = await picture(paint);
  await page.reload();
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'Bridge, мост\nline two!', bold: true }]);
  expect((await picture(paint)).equals(before)).toBe(true);
});

test('lines fit a drawn box and break anew as its side is dragged, and a corner scales the letters', async ({ paint }) => {
  await start(paint);
  const { page } = paint;
  await drag(paint, { x: 420, y: 160 }, { x: 760, y: 260 });
  await page.keyboard.type('one two three four five six seven');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  const [first] = await texts(paint);
  expect(first).toMatchObject({ wraps: true, width: 340, size: 48 });
  await expect(page.locator('[data-handle]')).toHaveCount(6);
  await pull(paint, '1,0', 200, 0);
  const [wider] = await texts(paint);
  expect(wider).toMatchObject({ width: 540, size: 48 });
  expect(wider!.height).toBeLessThan(first!.height);
  await pull(paint, '1,1', -270, 0);
  const [smaller] = await texts(paint);
  expect(smaller!.size).toBeLessThan(40);
  expect(smaller!.height / smaller!.width).toBeCloseTo(wider!.height / wider!.width);
});

test('what is typed is kept by the next tool, a new layer and a new drawing, and undo goes through the typing first', async ({ paint }) => {
  await start(paint);
  const { page } = paint;
  await page.mouse.click(420, 160);
  await page.keyboard.type('one two');
  // Undo of the drawing's buttons, not of the keyboard, which the text has anyway.
  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'tool.choose', { tool: 'brush' });
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'one ' }]);

  await dispatch(paint, 'tool.choose', { tool: 'text' });
  await page.mouse.click(420, 300);
  await page.keyboard.type('three');
  await dispatch(paint, 'layer.add');
  await paint.waitSettled();
  const { layers } = await state(paint);
  expect(layers.map(({ name }) => name)).toEqual(['Layer 1', 'Text', expect.any(String)]);
  expect(layers[1]!.shapes).toHaveLength(2);

  await page.mouse.click(420, 440);
  await page.keyboard.type('four');
  const address = page.url();
  await dispatch(paint, 'gallery.new');
  await expect.poll(() => page.url()).not.toBe(address);
  await expect.poll(async () => (await state(paint)).ready).toBe(true);
  await paint.waitSettled();
  expect((await state(paint)).layers).toHaveLength(1);
  await page.goto(address);
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'four' }]);
});

test('a word gets a look and a color of its own, and looks the same after a reload', async ({ paint }) => {
  await start(paint);
  const { page } = paint;
  await page.mouse.click(420, 200);
  await page.keyboard.type('one two');
  // The second press on a word selects it.
  await page.mouse.dblclick(530, 200);
  await page.keyboard.press('ControlOrMeta+b');
  await dispatch(paint, 'text.configure', { size: 96 });
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await page.getByRole('toolbar', { name: 'Text' }).getByRole('button', { name: 'Fill' }).click();
  // Over the canvas new letters show in their colors before a layer has them.
  await expect(page.locator('path[fill="#ff0000"]')).toHaveCount(1);
  await page.mouse.click(800, 500);
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([
    { text: 'one two', size: 48, bold: false, spans: [{ start: 4, end: 7, weight: 700, size: 96, fill: '#ff0000' }] }
  ]);
  const pixels = await picture(paint);
  const red = redness(pixels);
  expect(red).toBeGreaterThan(500);
  expect(await ink(paint)).toBeGreaterThan(red + 300);

  await page.reload();
  await paint.waitSettled();
  expect((await picture(paint)).equals(pixels)).toBe(true);
  expect(await texts(paint)).toMatchObject([{ spans: [{ start: 4, end: 7 }] }]);
});

test('text goes along the line of a shape, with its caret, follows the pen that changes its line, and shows the same after a reload', async ({ paint }) => {
  await start(paint);
  const { page } = paint;
  await dispatch(paint, 'text.configure', { align: 'center' });
  await dispatch(paint, 'tool.choose', { tool: 'shape' });
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: false, stroked: true, width: 4 });
  await drag(paint, { x: 480, y: 220 }, { x: 780, y: 520 });
  await paint.waitSettled();
  await page.keyboard.press('t');
  // The top of the circle, which is still selected.
  const bar = page.getByRole('toolbar', { name: 'Text' });
  await expect(bar.getByRole('button', { name: 'Write on the line' })).toBeVisible();
  await page.mouse.click(630, 220);
  await page.keyboard.type('along a round line');
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  await page.mouse.dblclick(630, 200);
  await page.screenshot({ path: test.info().outputPath('writing.png') });
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  const [round] = await texts(paint);
  expect(round).toMatchObject({ text: 'along a round line', align: 'center', line: { closed: true, lift: 2 } });
  await page.screenshot({ path: test.info().outputPath('selected.png') });

  await bar.getByRole('button', { name: 'Other side of the line' }).click();
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ line: { flipped: true } }]);
  await dispatch(paint, 'history.undo');
  const handle = (await page.getByLabel('Move the text along its line').boundingBox())!;
  await drag(paint, { x: handle.x + 12, y: handle.y + 12 }, { x: 760, y: 370 });
  await paint.waitSettled();
  const [slid] = await texts(paint);
  expect(slid!.line!.at - round!.line!.at).toBeCloseTo(0.25, 1);

  // The pen has the points of the line that the selected text stands on.
  await dispatch(paint, 'tool.choose', { tool: 'shape' });
  await dispatch(paint, 'shape.configure', { kind: 'pen' });
  await drag(paint, { x: 780, y: 370 }, { x: 880, y: 370 });
  await paint.waitSettled();
  const [pulled] = await texts(paint);
  const widest = (nodes: readonly { x: number }[]) => Math.max(...nodes.map(({ x }) => x)) - Math.min(...nodes.map(({ x }) => x));
  expect(widest(pulled!.line!.nodes) - widest(slid!.line!.nodes)).toBeCloseTo(100, 0);
  expect(pulled!.letters).toEqual(slid!.letters);
  await page.screenshot({ path: test.info().outputPath('pulled.png') });

  const before = await picture(paint);
  await page.reload();
  await paint.waitSettled();
  expect((await picture(paint)).equals(before)).toBe(true);
  expect(await texts(paint)).toEqual([pulled]);
});

async function start(paint: PaintPage) {
  await paint.goto();
  await paint.page.keyboard.press('t');
  await expect(paint.page.getByRole('button', { name: 'Font: Sans' })).toHaveAttribute('aria-busy', 'false');
}

async function drag({ page: { mouse } }: PaintPage, from: { x: number; y: number }, to: { x: number; y: number }) {
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(to.x, to.y, { steps: 6 });
  await mouse.up();
}

/** Drags a handle of the selected shape by CSS pixels. */
async function pull(paint: PaintPage, handle: string, dx: number, dy: number) {
  const { x, y, width, height } = (await paint.page.locator(`[data-handle="${handle}"]`).boundingBox())!;
  const from = { x: x + width / 2, y: y + height / 2 };
  await drag(paint, from, { x: from.x + dx, y: from.y + dy });
  await paint.waitSettled();
}

/** The text of the active layer, as the drawing has it. */
async function texts(paint: PaintPage) {
  const { layers, activeId } = await state(paint);
  const shapes = layers.find(({ id }) => id === activeId)?.shapes ?? [];
  return shapes.flatMap(({ geometry }) => (geometry.kind === 'text' ? [geometry] : []));
}

/** What the text being written says. */
function shownText({ page }: PaintPage) {
  return page.getByRole('textbox', { name: 'Text' }).inputValue();
}

async function picture({ page }: PaintPage) {
  return Buffer.from(await page.evaluate(async () => (await window.__paintDebug!.readComposedPixels()).data), 'base64');
}

/** How many pixels are red through and through. */
function redness(pixels: Buffer) {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    count += Number(pixels[index]! > 250 && pixels[index + 1]! < 5 && pixels[index + 2]! < 5 && pixels[index + 3]! > 250);
  }

  return count;
}

/** How many pixels of the view have paint. */
async function ink(paint: PaintPage) {
  const pixels = await picture(paint);
  let count = 0;
  for (let index = 3; index < pixels.length; index += 4) {
    count += Number(pixels[index]! > 0);
  }

  return count;
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
