// Covers: bend, reshape, shape-modes, shapes
import { expect, test, type PaintPage } from './support/fixtures';

/** Selected shapes bend together by a grid, and are shapes still. */

test('two shapes bend by one grid, which undo goes back through, and stay bent after a reload', async ({ paint }) => {
  const { page } = paint;
  await twoBoxes(paint);
  const before = await shapes(paint);
  await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Bend' }).click();
  const bar = page.getByRole('toolbar', { name: 'Bend shapes' });
  await expect(bar).toBeVisible();
  // The grid goes from (420, 200) to (720, 300). A drag of what lies in it takes the middle of its lower side down.
  await drag(paint, [570, 298], [570, 358]);
  await expect.poll(() => inkAt(paint, 500, 330)).toBe(255);
  expect(await shapes(paint)).toEqual(before);
  await drag(paint, [420, 200], [420, 170]);
  await dispatch(paint, 'history.undo');
  await expect.poll(() => inkAt(paint, 424, 180)).toBe(0);
  expect(await inkAt(paint, 500, 330)).toBe(255);

  await bar.getByRole('button', { name: 'Grid 2×2' }).click();
  await expect(bar.getByRole('button', { name: 'Grid 2×2' })).toHaveAttribute('aria-pressed', 'true');
  await bar.getByRole('button', { name: 'Keep the bend' }).click();
  await paint.waitSettled();
  await expect(bar).toHaveCount(0);
  const after = await shapes(paint);
  expect(after.map(({ id, geometry }) => [id, geometry.kind])).toEqual(before.map(({ id }) => [id, 'path']));
  await expect(page.locator('[data-handle]')).not.toHaveCount(0);
  expect([await inkAt(paint, 500, 330), await inkAt(paint, 640, 330), await inkAt(paint, 570, 250)]).toEqual([255, 255, 0]);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await shapes(paint)).toEqual(before);
  await dispatch(paint, 'history.redo');
  await paint.waitSettled();
  await page.reload();
  await paint.waitSettled();
  expect(await shapes(paint)).toEqual(after);
});

test('a dropped bend leaves the shapes as they were, and a tap beside the grid keeps one', async ({ paint }) => {
  const { page } = paint;
  await twoBoxes(paint);
  const before = await shapes(paint);
  await dispatch(paint, 'bend.start');
  await drag(paint, [570, 298], [570, 358]);
  await expect.poll(() => inkAt(paint, 500, 330)).toBe(255);
  await page.keyboard.press('Escape');
  await expect.poll(() => inkAt(paint, 500, 330)).toBe(0);
  expect(await shapes(paint)).toEqual(before);

  await dispatch(paint, 'bend.start');
  await drag(paint, [570, 298], [570, 358]);
  await page.mouse.click(860, 480);
  await paint.waitSettled();
  await expect(page.getByRole('toolbar', { name: 'Bend shapes' })).toHaveCount(0);
  expect((await shapes(paint)).map(({ geometry }) => geometry.kind)).toEqual(['path', 'path']);
});

/** Two boxes side by side, both selected. */
async function twoBoxes(paint: PaintPage) {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0, snaps: false });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [540, 300]);
  await drag(paint, [600, 200], [720, 300]);
  await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Select shapes' }).click();
  await drag(paint, [400, 180], [740, 320]);
}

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
