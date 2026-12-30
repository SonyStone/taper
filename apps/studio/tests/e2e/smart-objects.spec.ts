import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { dropFiles } from './support/dropFiles';
import { expect, test, type PaintPage } from './support/fixtures';

test('a picture dropped over a drawing is placed with the transform, and scaled down and up again loses nothing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint);
  await dropFiles(paint, [{ name: 'Checks.png', bytes: checks(400, 300), type: 'image/png' }]);
  const bar = page.getByRole('toolbar', { name: 'Transform actions' });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Distort' })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Warp' })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
  const sharp = await contrast(paint);
  expect(sharp).toBeGreaterThan(200);

  await scale(paint, 0.05);
  expect((await smartObject(paint)).matrix[0]).toBeCloseTo(0.05);
  await scale(paint, 20);
  expect((await smartObject(paint)).matrix.map((value) => Math.round(value * 1e6) / 1e6)).toMatchObject({ 0: 1, 1: 0, 3: 0, 4: 1 });
  expect(await contrast(paint)).toBe(sharp);
  // Turned and back is the picture again as well.
  await place(paint, { offset: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, angle: 0.4 });
  await place(paint, { offset: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, angle: -0.4 });
  await expect.poll(() => contrast(paint)).toBeGreaterThan(200);
});

test('a smart object keeps its picture through a reload and a Paint file, and is painted on once it is pixels', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint);
  await dropFiles(paint, [{ name: 'Checks.png', bytes: checks(400, 300), type: 'image/png' }]);
  await page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
  await scale(paint, 0.05);
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().saveState)).toBe('saved');
  await page.reload();
  await paint.waitSettled();
  await scale(paint, 20);
  expect(await contrast(paint)).toBeGreaterThan(200);
  await scale(paint, 0.05);

  const [download] = await Promise.all([page.waitForEvent('download'), dispatch(paint, 'file.download')]);
  await dropFiles(paint, [{ name: 'Saved.paint', bytes: await readFile(await download.path()) }]);
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().canUndo)).toBe(false);
  await paint.waitSettled();
  await scale(paint, 20);
  expect(await contrast(paint)).toBeGreaterThan(200);

  await stroke(paint);
  const notice = page.getByText('“Checks” is a smart object.');
  await expect(notice).toBeVisible();
  await page.getByRole('button', { name: 'Turn into pixels' }).click();
  await expect.poll(async () => (await active(paint))?.smartObject).toBeUndefined();
  await paint.waitSettled();
  const revision = () => page.evaluate(() => window.__paintDebug!.getState().revision);
  const before = await revision();
  await stroke(paint);
  expect(await revision()).toBeGreaterThan(before);
  await expect(notice).toHaveCount(0);
});

/** Scales the active layer about its middle, as one transform. */
function scale(paint: PaintPage, by: number) {
  return place(paint, { offset: { x: 0, y: 0 }, scale: { x: by, y: by }, angle: 0 });
}

async function place(paint: PaintPage, box: object) {
  await dispatch(paint, 'transform.toggle');
  await expect(paint.page.getByRole('toolbar', { name: 'Transform actions' })).toBeVisible();
  await dispatch(paint, 'transform.editPreview', { action: 'box', box });
  await dispatch(paint, 'transform.confirm');
  await paint.waitSettled();
}

async function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  const outcome = await page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params]);
  expect(outcome).toMatchObject({ status: 'committed' });
}

/** The active layer of the drawing. */
function active({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    const layer = layers.find(({ id }) => id === activeId);
    return layer?.kind === 'raster' ? { smartObject: layer.smartObject } : undefined;
  });
}

async function smartObject(paint: PaintPage) {
  return (await active(paint))!.smartObject!;
}

/** How far apart the lightest and the darkest pixels in the middle of the picture are, which is little where it is blurred. */
async function contrast(paint: PaintPage) {
  const { page } = paint;
  const { matrix, width, height } = await smartObject(paint);
  const [a, b, c, d, e, f] = matrix;
  const center = { x: Math.round(a * width / 2 + b * height / 2 + c), y: Math.round(d * width / 2 + e * height / 2 + f) };
  const values = await page.evaluate(async ({ x, y }) => {
    const reds: number[] = [];
    for (let step = -6; step <= 6; step++) {
      const { finalRgba } = await window.__paintDebug!.inspectPixel({ x: x + step, y });
      reds.push(finalRgba[0]!);
    }

    return reds;
  }, center);
  return Math.max(...values) - Math.min(...values);
}

async function stroke(paint: PaintPage) {
  const { mouse } = paint.page;
  await mouse.move(560, 360);
  await mouse.down();
  await mouse.move(700, 380, { steps: 5 });
  await mouse.up();
  await paint.waitSettled();
}

/** Black and white squares, four pixels wide. */
function checks(width: number, height: number) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = ((x >> 2) + (y >> 2)) % 2 ? 255 : 0;
      png.data.set([value, value, value, 255], (y * width + x) * 4);
    }
  }

  return PNG.sync.write(png);
}
