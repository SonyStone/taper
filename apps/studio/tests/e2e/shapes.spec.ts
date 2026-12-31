// Covers: pen, shape-modes, shapes
import { expect, test, type PaintPage } from './support/fixtures';

/** Shapes stay shapes: they are drawn, changed and moved as such, and only painting asks for their pixels. */

const box = { left: 420, top: 200, right: 620, bottom: 340 };
const middle = { x: 520, y: 270 };

test('a shape is drawn, resized by its handle and undone step by step, and is still one after a reload', async ({ paint }) => {
  await rectangle(paint);
  const { page } = paint;
  expect(await shapes(paint)).toMatchObject([{ geometry: { kind: 'rect', width: 200, height: 140 } }]);
  expect([await inkAt(paint, middle.x, middle.y), await inkAt(paint, 640, 270)]).toEqual([255, 0]);

  const side = page.locator('[data-handle="1,0"]');
  const { x, y } = await center(side);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 6 });
  await expect.poll(() => inkAt(paint, 660, 270)).toBe(255);
  const shown = await picture(paint);
  await page.mouse.up();
  await paint.waitSettled();
  // What showed during the drag is what is kept, and the edge is as sharp as before.
  expect((await picture(paint)).equals(shown)).toBe(true);
  expect(await shapes(paint)).toMatchObject([{ geometry: { width: 260, height: 140 } }]);
  expect([await inkAt(paint, 678, 270), await inkAt(paint, 682, 270)]).toEqual([255, 0]);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await shapes(paint)).toMatchObject([{ geometry: { width: 200, height: 140 } }]);
  expect(await inkAt(paint, 660, 270)).toBe(0);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect((await layers(paint)).map((layer) => layer.shapes)).toEqual([undefined]);
  await dispatch(paint, 'history.redo');
  await dispatch(paint, 'history.redo');
  await paint.waitSettled();

  await page.reload();
  await paint.waitSettled();
  expect(await shapes(paint)).toMatchObject([{ geometry: { width: 260, height: 140 } }]);
  expect(await inkAt(paint, 678, 270)).toBe(255);
});

test('shapes share a layer, are chosen with a tap and deleted with a key', async ({ paint }) => {
  await rectangle(paint);
  const { page } = paint;
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  const draw = bar.getByRole('button', { name: 'Draw a shape' });
  await expect(draw).toHaveAttribute('aria-pressed', 'true');
  await draw.click();
  await expect(page.getByRole('menuitemradio', { name: 'Rectangle' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'Ellipse' }).click();
  await expect(page.getByRole('menu', { name: 'Draw a shape' })).toBeHidden();
  await drag(paint, { x: 660, y: 200 }, { x: 760, y: 340 });
  expect((await shapes(paint))?.map(({ geometry }) => geometry.kind)).toEqual(['rect', 'ellipse']);

  await page.mouse.click(middle.x, middle.y);
  await expect(page.locator('[data-handle]')).toHaveCount(8);
  await page.keyboard.press('Delete');
  await paint.waitSettled();
  expect((await shapes(paint))?.map(({ geometry }) => geometry.kind)).toEqual(['ellipse']);
  expect([await inkAt(paint, middle.x, middle.y), await inkAt(paint, 710, 270)]).toEqual([0, 255]);
  await expect(page.locator('[data-handle]')).toHaveCount(0);
});

test('a transform turns the shapes themselves, stamps copies of them, and offers no bending', async ({ paint }) => {
  await rectangle(paint);
  const { page } = paint;
  await dispatch(paint, 'transform.toggle');
  const actions = page.getByRole('toolbar', { name: 'Transform actions' });
  await expect(actions.getByRole('button', { name: 'Rotate 90°' })).toBeVisible();
  await expect(actions.getByRole('button', { name: 'Warp', exact: true })).toHaveCount(0);
  await expect(actions.getByRole('button', { name: 'Distort', exact: true })).toHaveCount(0);

  await actions.getByRole('button', { name: 'Stamp a copy' }).click();
  await actions.getByRole('button', { name: 'Rotate 90°' }).click();
  await actions.getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
  const [, first, copy] = await layers(paint);
  expect(first!.shapes).toMatchObject([{ geometry: { width: 200, height: 140 }, matrix: [1, 0, 0, 1, expect.any(Number), expect.any(Number)] }]);
  const turned = copy!.shapes![0]!;
  expect(turned.geometry).toMatchObject({ kind: 'rect' });
  expect(turned.matrix[0]).toBeCloseTo(0);
  expect(Math.abs(turned.matrix[1])).toBeCloseTo(1);
  // The copy stands upright over the one that stayed.
  expect([await inkAt(paint, middle.x, 180), await inkAt(paint, middle.x + 80, 180)]).toEqual([255, 0]);
  expect(await inkAt(paint, box.left + 5, middle.y)).toBe(255);
});

test('a stroke on a layer of shapes asks to turn them into pixels, and then paints', async ({ paint }) => {
  await rectangle(paint);
  const { page } = paint;
  await dispatch(paint, 'brush.usePreset', { id: 'builtin:hard-ink' });
  await dispatch(paint, 'brush.setSize', { size: 40 });
  await drag(paint, { x: 440, y: 450 }, { x: 600, y: 450 });
  expect(await inkAt(paint, middle.x, 450)).toBe(0);
  await page.getByRole('button', { name: 'Turn into pixels' }).click();
  await paint.waitSettled();
  expect(await shapes(paint)).toBeUndefined();
  expect(await inkAt(paint, middle.x, middle.y)).toBe(255);
  await drag(paint, { x: 440, y: 450 }, { x: 600, y: 450 });
  expect(await inkAt(paint, middle.x, 450)).toBe(255);

  // Undone, the pixels are shapes again.
  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await shapes(paint)).toHaveLength(1);
});

/** Draws a filled rectangle over {@link box} on a layer of its own. */
async function rectangle(paint: PaintPage) {
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await paint.page.keyboard.press('u');
  await drag(paint, { x: box.left, y: box.top }, { x: box.right, y: box.bottom });
}

async function drag(paint: PaintPage, from: { x: number; y: number }, to: { x: number; y: number }) {
  const { mouse } = paint.page;
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(to.x, to.y, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

async function center(target: ReturnType<PaintPage['page']['locator']>) {
  const { x, y, width, height } = (await target.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** The shapes of the active layer. */
async function shapes(paint: PaintPage) {
  const { layers, activeId } = await state(paint);
  return layers.find(({ id }) => id === activeId)?.shapes;
}

async function layers(paint: PaintPage) {
  return (await state(paint)).layers;
}

/** The drawing as the canvas shows it, without paper or overlays. */
async function picture({ page }: PaintPage) {
  return Buffer.from(await page.evaluate(async () => (await window.__paintDebug!.readComposedPixels()).data), 'base64');
}

/** How opaque the paint shows at a point of the page. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
