// Covers: shapes
import { expect, test, type PaintPage } from './support/fixtures';

test('letters and lines become paths that look the same, each in one undo step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#c02040' });
  await page.keyboard.press('t');
  await expect(page.getByRole('button', { name: 'Font: Sans' })).toHaveAttribute('aria-busy', 'false');
  await page.mouse.click(420, 200);
  await page.keyboard.type('Big &');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  const written = await pixels(paint);
  await page.keyboard.press('ControlOrMeta+Shift+O');
  await expect.poll(() => kinds(paint)).toEqual(['path', 'path', 'path', 'path']);
  await paint.waitSettled();
  // The edges are cut into straight sides from elsewhere, less than a tenth of a pixel off.
  expect(differing(written, await pixels(paint), 24)).toBe(0);

  // The letters are shapes now, taken hold of one by one.
  await expect(page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Select shapes' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ControlOrMeta+z');
  await paint.waitSettled();
  expect(await kinds(paint)).toEqual(['text']);

  await dispatch(paint, 'color.set', { color: '#2040c0' });
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: true, width: 24 });
  await dispatch(paint, 'tool.choose', { tool: 'shape' });
  await page.mouse.move(520, 320);
  await page.mouse.down();
  await page.mouse.move(760, 480, { steps: 6 });
  await page.mouse.up();
  await paint.waitSettled();
  const lined = await pixels(paint);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Make paths' }).click();
  await expect(page.getByRole('menuitem', { name: 'Letters to paths' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Line to a filled path' }).click();
  await expect.poll(() => kinds(paint)).toEqual(['text', 'ellipse', 'path']);
  await paint.waitSettled();
  expect(differing(lined, await pixels(paint), 24)).toBe(0);
});

/** The kinds of all shapes, bottom to top. */
function kinds({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.flatMap(({ shapes = [] }) => shapes.map(({ geometry }) => geometry.kind)));
}

/** What the canvas shows between the parts of the board. */
async function pixels({ page }: PaintPage) {
  const data = await page.evaluate(async () => (await window.__paintDebug!.readComposedPixels({ x: 400, y: 150, width: 400, height: 380 })).data);
  return Buffer.from(data, 'base64');
}

/** How many pixels differ by more than `most` levels. */
function differing(before: Buffer, after: Buffer, most: number) {
  let count = 0;
  for (let index = 0; index < before.length; index += 4) {
    count += Number([0, 1, 2, 3].some((channel) => Math.abs(before[index + channel]! - after[index + channel]!) > most));
  }

  return count;
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
