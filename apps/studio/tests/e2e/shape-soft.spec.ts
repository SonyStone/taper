// Covers: shapes
import { readFile } from 'node:fs/promises';
import { expect, test, type PaintPage } from './support/fixtures';

/** Edges of a shape run out softly on the canvas, in its pixels and in files. */

test('soft edges show as they are dragged, are kept as one step, and are the same after a reload', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [500, 220], [700, 420]);
  // The middle, inside of the right edge, on it, outside of it, and far from it.
  const profile = () => Promise.all([600, 692, 700, 708, 760].map((x) => inkAt(paint, x, 320)));
  expect(await profile()).toEqual([255, 255, expect.any(Number), 0, 0]);

  const field = page.getByRole('toolbar', { name: 'Shapes' }).getByRole('spinbutton', { name: 'Soft edges' });
  await field.fill('8');
  await field.press('Enter');
  await paint.waitSettled();
  const soft = await profile();
  // What a Gaussian leaves one deviation inside of an edge, on it and one outside.
  for (const [index, wanted] of [255, 215, 128, 40, 0].entries()) {
    expect(Math.abs(soft[index]! - wanted), `${soft}`).toBeLessThanOrEqual(8);
  }

  expect((await shapes(paint))[0]).toMatchObject({ soft: 8, geometry: { kind: 'rect', width: 200, height: 200 } });
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect((await shapes(paint))[0]).not.toHaveProperty('soft');
  await dispatch(paint, 'history.redo');
  await paint.waitSettled();

  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const written = await readFile((await (await saving).path())!, 'utf8');
  expect(written).toContain('<feGaussianBlur stdDeviation="8"/>');
  expect(written).toMatch(/<g filter="url\(#soft-1\)"><rect /);
  await page.evaluate(async (written) => {
    await window.__paintDebug!.dispatch('file.placeImage', { file: new File([written], 'Again.svg', { type: 'image/svg+xml' }) });
  }, written);
  await paint.waitSettled();
  expect(await shapes(paint)).toMatchObject([{ soft: 8, fill: '#ff0000', geometry: { kind: 'rect', width: 200, height: 200 } }]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();

  await page.reload();
  await paint.waitSettled();
  expect(await profile()).toEqual(soft);
  // Its pixels, which other tools take, are what showed.
  await dispatch(paint, 'layer.rasterize', { id: await page.evaluate(() => window.__paintDebug!.getState().activeId) });
  await paint.waitSettled();
  const pixels = await profile();
  pixels.forEach((value, index) => expect(Math.abs(value! - soft[index]!), `${pixels} ${soft}`).toBeLessThanOrEqual(3));
});

test('a line made of a drawing has soft edges like any shape, and both are the same after a reload', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'line', width: 60, snaps: false });
  await page.keyboard.press('u');
  await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Line style' }).click();
  await page.getByRole('menuitemradio', { name: 'Taper' }).click();
  await page.keyboard.press('Escape');
  await drag(paint, [460, 300], [800, 300]);
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  const field = page.getByRole('toolbar', { name: 'Shapes' }).getByRole('spinbutton', { name: 'Soft edges' });
  await field.fill('5');
  await field.press('Enter');
  await paint.waitSettled();
  const [line] = await shapes(paint);
  expect(line).toMatchObject({ soft: 5, stroke: { art: { parts: expect.any(Array) as unknown[] } } });
  const across = () => Promise.all([260, 270, 280, 290, 300, 310, 320, 330, 340].map((y) => inkAt(paint, 640, y)));
  const before = await across();
  expect(before[4]).toBeGreaterThan(200);
  expect(before.filter((value) => value! > 10 && value! < 245).length).toBeGreaterThan(1);
  await page.waitForFunction(() => window.__paintDebug!.getState().saveState === 'saved');
  await page.reload();
  await paint.waitSettled();
  expect(await shapes(paint)).toEqual([line]);
  expect(await across()).toEqual(before);
});

test('soft lines of a changing width and of a drawing come back from an SVG file as they were, unless it was changed', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'line', width: 40, snaps: false });
  await page.keyboard.press('u');
  await drag(paint, [460, 200], [800, 240]);
  await dispatch(paint, 'shape.configure', { kind: 'width' });
  await dispatch(paint, 'width.shape', { taper: true });
  await paint.waitSettled();
  await dispatch(paint, 'shape.deselect');
  await dispatch(paint, 'shape.configure', { kind: 'line' });
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Line style' }).click();
  await page.getByRole('menuitemradio', { name: 'Leaves' }).click();
  await page.keyboard.press('Escape');
  await drag(paint, [460, 400], [800, 440]);
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await drag(paint, [420, 150], [860, 500]);
  const field = bar.getByRole('spinbutton', { name: 'Soft edges' });
  await field.fill('4');
  await field.press('Enter');
  await paint.waitSettled();
  const before = await shapes(paint);
  expect(before).toMatchObject([{ soft: 4, geometry: { subpaths: [{ widths: expect.any(Array) as unknown[] }] } }, { soft: 4, stroke: { art: { name: 'Leaves' } } }]);

  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const written = await readFile((await (await saving).path())!, 'utf8');
  const place = async (text: string) => {
    await page.evaluate(async (text) => {
      await window.__paintDebug!.dispatch('file.placeImage', { file: new File([text], 'Again.svg', { type: 'image/svg+xml' }) });
    }, text);
    await paint.waitSettled();
  };
  await place(written);
  // Elsewhere on the drawing, and new ones; all else is the same.
  const same = ({ id: _, matrix: [a, b, c, d], ...shape }: (typeof before)[number]) => ({ ...shape, turn: [a, b, c, d] });
  const again = await shapes(paint);
  expect(again.map(same)).toEqual(before.map(same));
  expect(new Set([...before, ...again].map(({ id }) => id)).size).toBe(4);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();

  // Once another program gives them another color, what they show counts and not what they were.
  await place(written.replaceAll(/fill="#[0-9a-f]{6}"/g, 'fill="#00aa00"'));
  const changed = await shapes(paint);
  expect(changed).toMatchObject([{ soft: 4, fill: '#00aa00' }, { soft: 4, fill: '#00aa00' }]);
  expect(JSON.stringify(changed)).not.toMatch(/"(?:widths|art)"/);
});

test('edges that take long to make soft are sharp while a drag changes the shape, and soft as soon as it is over', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0, snaps: false });
  await page.keyboard.press('u');
  await drag(paint, [460, 180], [860, 500]);
  for (const [soft, whileDragged] of [[4, 255], [20, 215]] as const) {
    const field = page.getByRole('toolbar', { name: 'Shapes' }).getByRole('spinbutton', { name: 'Soft edges' });
    await field.fill(String(soft));
    await field.press('Enter');
    await paint.waitSettled();
    const { x, y, width, height } = (await page.locator('[data-handle="1,0"]').boundingBox())!;
    const [from, at] = [x + width / 2, y + height / 2];
    await page.mouse.move(from, at);
    await page.mouse.down();
    await page.mouse.move(from + 40, at, { steps: 4 });
    // One deviation inside of the edge a Gaussian leaves 84% of the paint.
    await expect.poll(async () => Math.abs((await inkAt(paint, from + 40 - soft, 250))! - whileDragged)).toBeLessThanOrEqual(8);
    await page.mouse.up();
    await paint.waitSettled();
    expect(Math.abs((await inkAt(paint, from + 40 - soft, 250))! - 215)).toBeLessThanOrEqual(8);
  }
});

async function shapes({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return [...layers.find(({ id }) => id === activeId)!.shapes!];
  });
}

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** How much paint shows at a point of the canvas. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3];
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
