// Covers: trace
import { expect, test, type PaintPage } from './support/fixtures';

test('a picture turns into shapes on a layer of their own, which stands in for it', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await place(paint, `<rect width="300" height="200" fill="#2060c0"/><circle cx="100" cy="100" r="60" fill="#f0c020"/><circle cx="100" cy="100" r="30" fill="#c02040"/>`);
  const [picture] = await layers(paint);
  await dispatch(paint, 'trace.start');
  const bar = page.getByRole('toolbar', { name: 'Turn into shapes' });
  await expect(bar.getByRole('status')).toContainText('3 shapes');

  // The shapes show where the picture is, and the drawing has none of them yet.
  const [x, y] = await middle(paint);
  await paint.waitSettled();
  expect(await colorAt(paint, x - 50, y)).toEqual([192, 32, 64]);
  expect(await colorAt(paint, x - 95, y)).toEqual([240, 192, 32]);
  expect(await layers(paint)).toEqual([picture]);

  // A pen that comes down shows the picture and draws nothing.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 20, { steps: 4 });
  await page.mouse.up();
  await paint.waitSettled();
  expect(await layers(paint)).toEqual([picture]);
  await expect(bar).toBeVisible();

  await bar.getByRole('button', { name: 'Keep the shapes' }).click();
  await expect(bar).toHaveCount(0);
  await expect.poll(async () => (await layers(paint)).map(({ visible, fills }) => [visible, fills])).toEqual([[false, []], [true, ['#2060c0', '#f0c020', '#c02040']]]);
  await paint.waitSettled();
  expect(await colorAt(paint, x - 50, y)).toEqual([192, 32, 64]);
  expect(await colorAt(paint, x + 100, y)).toEqual([32, 96, 192]);

  // One undo step takes the shapes away and brings the picture back.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => layers(paint)).toEqual([picture]);
});

test('ink turns into lines as wide as it is, and Escape leaves the drawing as it was', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await place(paint, `<rect width="300" height="200" fill="#ffffff"/><path d="M20 60 L280 50 L280 70Z" fill="#101828"/><path d="M40 150 H260" stroke="#101828" stroke-width="8"/>`);
  await dispatch(paint, 'trace.start');
  const bar = page.getByRole('toolbar', { name: 'Turn into shapes' });
  await bar.getByRole('button', { name: 'Lines' }).click();
  await expect(bar.getByRole('status')).toContainText('2 shapes');
  await expect(bar.getByRole('spinbutton', { name: 'Darkness' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  expect(await layers(paint)).toHaveLength(1);

  // What changes the drawing ends it as well.
  await dispatch(paint, 'trace.start');
  await expect(bar.getByRole('status')).toContainText('2 shapes');
  await dispatch(paint, 'layer.add');
  await expect(bar).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await layers(paint)).length).toBe(1);

  // The kind is remembered.
  await dispatch(paint, 'trace.start');
  await expect(bar.getByRole('status')).toContainText('2 shapes');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layers(paint)).length).toBe(2);
  const lines = await page.evaluate(() => window.__paintDebug!.getState().layers.at(-1)!.shapes!.map(({ stroke, geometry }) => ({
    width: stroke!.width, stops: geometry.kind === 'path' ? (geometry.subpaths[0]!.widths?.length ?? 0) : 0
  })));
  const [wedge, even] = lines.sort((a, b) => b.width - a.width) as [typeof lines[number], typeof lines[number]];
  expect(wedge.width).toBeGreaterThan(15);
  expect(wedge.stops).toBeGreaterThan(1);
  expect(even.width).toBeCloseTo(8, 0);
});

test('only the selected part turns into shapes, and the picture stays', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await place(paint, `<rect width="300" height="200" fill="#2060c0"/>`);
  const [x, y] = await middle(paint);
  await dispatch(paint, 'tool.choose', { tool: 'lasso' });
  await page.mouse.move(x - 60, y - 40);
  await page.mouse.down();
  await page.mouse.move(x, y - 40, { steps: 4 });
  await page.mouse.move(x, y + 40, { steps: 4 });
  await page.mouse.move(x - 60, y + 40, { steps: 4 });
  await page.mouse.up();
  await paint.waitSettled();
  await dispatch(paint, 'trace.start');
  await expect(page.getByRole('toolbar', { name: 'Turn into shapes' }).getByRole('status')).toContainText('1 shape');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layers(paint)).map(({ visible, fills }) => [visible, fills])).toEqual([[true, []], [true, ['#2060c0']]]);
});

/** Puts an SVG drawing, as pixels, on a layer in the middle of the view: 300 by 200 pixels. */
async function place({ page, waitSettled }: PaintPage, drawing: string) {
  await page.evaluate(async (drawing) => {
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">${drawing}</svg>`)}`;
    await image.decode();
    const canvas = new OffscreenCanvas(300, 200);
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    const file = new File([await canvas.convertToBlob()], 'picture.png', { type: 'image/png' });
    await window.__paintDebug!.dispatch('file.placeImage', { file });
  }, drawing);
  await waitSettled();
}

/** The layers over the empty one that a drawing starts with, bottom to top. */
function layers({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.slice(1).map(({ id, visible, shapes = [] }) => ({ id, visible, fills: shapes.map(({ fill }) => fill) })));
}

/** The middle of the view on the page. */
async function middle({ page }: PaintPage): Promise<[number, number]> {
  const box = (await page.locator('canvas').first().boundingBox())!;
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
}

async function colorAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return [...Buffer.from(data, 'base64').subarray(0, 3)];
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
