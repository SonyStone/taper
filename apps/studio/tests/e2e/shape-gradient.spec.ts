// Covers: shape-gradient, shapes
import { expect, test, type PaintPage } from './support/fixtures';

test('a drag over a shape paints it with a gradient that goes along with it, and its colors are changed on the canvas', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await dispatch(paint, 'shape.configure', { kind: 'rect' });
  await page.keyboard.press('u');
  await drag(paint, [420, 220], [720, 420]);
  await dispatch(paint, 'color.set', { color: '#0000ff' });
  await page.keyboard.press('Shift+G');
  await expect(page.locator('[data-handle]')).toHaveCount(0);
  await drag(paint, [420, 300], [720, 300]);
  await expectColors(paint, [[430, 240], [570, 400], [710, 240]], [[246, 0, 9], [128, 0, 128], [9, 0, 246]]);

  // A color put in the middle, and given another one.
  await dispatch(paint, 'color.set', { color: '#00ff00' });
  await page.mouse.click(570, 300);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Color here', exact: true }).click();
  await paint.waitSettled();
  await expectColors(paint, [[570, 400], [710, 240]], [[0, 255, 0], [0, 17, 238]]);
  await page.keyboard.press('Delete');
  await paint.waitSettled();
  await expectColors(paint, [[570, 400]], [[128, 0, 128]]);

  // It moves with the shape, and is there after the page was loaded again.
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await drag(paint, [570, 320], [570, 420]);
  await expectColors(paint, [[430, 340], [570, 500]], [[246, 0, 9], [128, 0, 128]]);
  await page.reload();
  await paint.waitSettled();
  await expectColors(paint, [[430, 340], [570, 500]], [[246, 0, 9], [128, 0, 128]]);
  // The pixels the layer has of it are the same.
  await dispatch(paint, 'layer.rasterize');
  await paint.waitSettled();
  await expectColors(paint, [[430, 340], [570, 500]], [[246, 0, 9], [128, 0, 128]]);
});

test('text gets a gradient and keeps it while it is written on', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.keyboard.press('t');
  await expect(page.getByRole('button', { name: 'Font: Sans' })).toHaveAttribute('aria-busy', 'false');
  await page.mouse.click(420, 300);
  await page.keyboard.type('Wide');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  await dispatch(paint, 'tool.chooseShapeGradient');
  // A tap takes hold of a shape where none is held.
  await page.mouse.click(470, 300);
  await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Linear gradient' }).click();
  await paint.waitSettled();
  const texts = () => page.evaluate(() => window.__paintDebug!.getState().layers.flatMap(({ shapes = [] }) => shapes));
  expect(await texts()).toMatchObject([{ geometry: { kind: 'text', text: 'Wide' }, fill: { kind: 'linear' } }]);

  await page.keyboard.press('t');
  await page.mouse.click(470, 300);
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type('r');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  expect(await texts()).toMatchObject([{ geometry: { text: 'Wider' }, fill: { kind: 'linear' } }]);
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** Expects colors at points of the page; the middle of a pixel may lie half of one beside the point. */
async function expectColors({ page }: PaintPage, points: [number, number][], colors: [number, number, number][]) {
  const read = await page.evaluate(async (points) => Promise.all(points.map(async ([x, y]) => {
    const rect = { x: Math.round(x * devicePixelRatio), y: Math.round(y * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  })), points);
  const shown = read.map((data) => [...Buffer.from(data, 'base64').subarray(0, 3)]);
  const off = shown.flatMap((color, index) => color.map((channel, at) => Math.abs(channel - colors[index]![at]!)));
  expect(Math.max(...off), `${JSON.stringify(shown)} in place of ${JSON.stringify(colors)}`).toBeLessThanOrEqual(2);
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
