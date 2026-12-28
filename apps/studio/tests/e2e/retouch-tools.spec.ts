import { expect, test, type PaintPage } from './support/fixtures';

/** The built-in tools that work on the paint that is there. */

test('Smudge drags paint, Blur softens an edge, Sharpen brings it back and the Mixer brush blends', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await use(paint, 'builtin:hard-ink');
  await dispatch(paint, 'brush.setSize', { size: 200 });
  await dispatch(paint, 'color.set', { color: '#2040d0' });
  await drag(paint, [600, 360], [700, 360]);
  await dispatch(paint, 'color.set', { color: '#c02020' });
  await drag(paint, [400, 360], [500, 360]);
  const red = await pixel(paint, 480, 360);
  const blue = await pixel(paint, 700, 360);
  /** Where the red ends and the blue begins. */
  const edge = await firstPixel(paint, blue);
  expect(await pixel(paint, edge - 6, 360)).toEqual(red);

  await use(paint, 'builtin:smudge');
  await drag(paint, [edge - 60, 360], [edge + 80, 360]);
  expect(distance(await pixel(paint, edge + 15, 360), blue)).toBeGreaterThan(40);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled({ persisted: false });
  expect(await pixel(paint, edge + 15, 360)).toEqual(blue);

  const hard = await steepest(paint, edge);
  await use(paint, 'builtin:blur');
  await drag(paint, [edge, 320], [edge, 400]);
  const soft = await steepest(paint, edge);
  expect(soft).toBeLessThan(hard / 2);
  expect(await pixel(paint, 440, 360)).toEqual(red);

  await use(paint, 'builtin:sharpen');
  await drag(paint, [edge, 320], [edge, 400]);
  expect(await steepest(paint, edge)).toBeGreaterThan(soft * 1.2);

  await use(paint, 'builtin:mixer');
  await drag(paint, [660, 360], [760, 360]);
  // Neither the paint that was there nor the red on the brush.
  const mixed = await pixel(paint, 730, 360);
  expect(distance(mixed, blue)).toBeGreaterThan(30);
  expect(distance(mixed, red)).toBeGreaterThan(30);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the Smudge button lends its tool, whose strength takes the place of opacity', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const smudge = page.locator('[data-part="ps-smudge"]').getByRole('button');
  const level = page.locator('[data-part="ps-opacity"]');
  await use(paint, 'builtin:hard-ink');
  await expect(level).toContainText('Opacity');

  await smudge.click();
  await expect(smudge).toHaveAttribute('aria-pressed', 'true');
  await expect(level).toContainText(/strength/i);
  await expect(level.getByRole('spinbutton')).toHaveValue('60');
  await level.getByRole('spinbutton').fill('35');
  await page.keyboard.press('Enter');
  await expect(level.getByRole('spinbutton')).toHaveValue('35');

  // A second press goes back to the brush painted with, whose opacity is untouched.
  await smudge.click();
  await expect.poll(async () => (await state(paint)).brush.id).toBe('builtin:hard-ink');
  await expect(level).toContainText('Opacity');
  await expect(level.getByRole('spinbutton')).toHaveValue('100');

  // The strength is the tool's, and stays with it over a reload.
  await smudge.click();
  await expect(level.getByRole('spinbutton')).toHaveValue('35');
  await paint.waitSettled();
  await page.reload();
  await paint.waitSettled();
  await expect(level).toContainText(/strength/i);
  await expect(level.getByRole('spinbutton')).toHaveValue('35');
});

async function use(paint: PaintPage, id: string) {
  await dispatch(paint, 'brush.usePreset', { id });
  await expect.poll(async () => (await state(paint)).brush.id).toBe(id);
}

async function drag(paint: PaintPage, from: readonly [number, number], to: readonly [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 20 });
  await mouse.up();
  await paint.waitSettled({ persisted: false });
}

/** The first pixel of `color` in the row at 360, between the two paints. */
async function firstPixel(paint: PaintPage, color: readonly number[]) {
  for (let x = 500; x < 700; x += 1) {
    if (distance(await pixel(paint, x, 360), color) === 0) {
      return x;
    }
  }

  throw new Error('The row has no such color.');
}

/** The largest step from one pixel to the next across the edge: how sharp it is. */
async function steepest(paint: PaintPage, edge: number) {
  let step = 0;
  let before = await pixel(paint, edge - 16, 360);
  for (let x = edge - 15; x < edge + 16; x += 1) {
    const next = await pixel(paint, x, 360);
    step = Math.max(step, distance(before, next));
    before = next;
  }

  return step;
}

/** The paint the canvas shows at a point in CSS pixels, without the paper: premultiplied RGBA. */
async function pixel({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return [...Buffer.from(data, 'base64')];
}

function distance(a: readonly number[], b: readonly number[]) {
  return Math.hypot(...a.map((value, index) => value - b[index]!));
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
