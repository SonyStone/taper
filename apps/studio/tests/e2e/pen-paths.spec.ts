// Covers: pen, shape-modes, shapes
import { expect, test, type PaintPage } from './support/fixtures';

/** The pen draws paths point by point, and changes the points of any shape. */

test('a filled path is drawn point by point, also while it covers nothing yet, closed, and is there after a reload', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.keyboard.press('p');
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await expect(bar.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dispatch(paint, 'shape.configure', { penFilled: true, penStroked: false });

  await tap(paint, 420, 200);
  await tap(paint, 620, 200);
  await drag(paint, [620, 340], [520, 340]);
  // The next curve would go to the pointer, and is no part of the drawing.
  await page.mouse.move(420, 340);
  await expect(bar.getByRole('button', { name: 'End the line' })).toBeVisible();
  await tap(paint, 420, 200);
  await paint.waitSettled();
  await expect(bar.getByRole('button', { name: 'End the line' })).toHaveCount(0);
  expect(await lines(paint)).toMatchObject([{ closed: true, nodes: { length: 3 } }]);
  expect([await inkAt(paint, 600, 220), await inkAt(paint, 430, 330)]).toEqual([255, 0]);

  await page.reload();
  await paint.waitSettled();
  expect(await lines(paint)).toMatchObject([{ closed: true, nodes: [{}, {}, { smooth: true }] }]);
  expect(await inkAt(paint, 600, 220)).toBe(255);
});

test('undo takes the points of a line back one by one, the drawing going on from the one before', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.keyboard.press('p');
  await tap(paint, 420, 200);
  await tap(paint, 620, 200);
  await tap(paint, 620, 340);
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 3 } }]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 2 } }]);
  await tap(paint, 420, 340);
  expect(await lines(paint)).toMatchObject([{ closed: false, nodes: { length: 3 } }]);
  await page.keyboard.press('Enter');
  await tap(paint, 700, 450);
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 3 } }]);
});

test('the points of a drawn rectangle are moved, made smooth and deleted, by hand and with the bar next to them', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [620, 340]);
  await expect(page.locator('[data-handle]')).toHaveCount(8);
  await page.keyboard.press('p');
  await expect(page.locator('[data-handle]')).toHaveCount(0);

  await drag(paint, [620, 340], [700, 400]);
  await paint.waitSettled();
  expect([await inkAt(paint, 680, 380), await inkAt(paint, 705, 350)]).toEqual([255, 0]);
  const points = page.getByRole('toolbar', { name: 'Points' });
  await expect(points.getByRole('button', { name: 'Slide along the line' })).toBeDisabled();
  await points.getByRole('button', { name: 'Smooth point' }).click();
  await paint.waitSettled();
  // The sides swell out as they go around the point.
  expect(await inkAt(paint, 705, 350)).toBe(255);
  await expect(points.getByRole('button', { name: 'Slide along the line' })).toBeEnabled();

  // The canvas shows the picked point in the frames of the drawing, and the drawing itself has none of it.
  await page.mouse.move(420, 450);
  await expect.poll(() => presentedAt(paint, 700, 400)).toEqual([0x41, 0x9b, 0xcf]);
  await page.keyboard.press('Delete');
  await paint.waitSettled();
  expect(await lines(paint)).toMatchObject([{ closed: true, nodes: { length: 3 } }]);
  await expect(points).toHaveCount(0);

  await page.keyboard.press('Escape');
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 3 } }]);
  await tap(paint, 700, 480);
  await expect(page.locator('[data-handle]')).toHaveCount(0);
});

test('a corner is rounded by its grip and cut with the bar, and is still one after a reload', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [620, 340]);
  await page.keyboard.press('p');
  await tap(paint, 620, 200);
  const grip = 26 * Math.SQRT1_2;
  await drag(paint, [620 - grip, 200 + grip], [620 - grip - 60, 200 + grip + 60]);
  expect(await lines(paint)).toMatchObject([{ nodes: [{}, { corner: { radius: 60, kind: 'round' } }, {}, {}] }]);
  // The tip is gone; what a straight cut would take besides is there.
  const between = [620 - 24, 200 + 24] as const;
  expect([await inkAt(paint, 612, 208), await inkAt(paint, ...between)]).toEqual([0, 255]);

  const points = page.getByRole('toolbar', { name: 'Points' });
  await points.getByRole('button', { name: 'Round corner' }).click();
  await points.getByRole('button', { name: 'Corner rounded inwards' }).click();
  await expect(points.getByRole('button', { name: 'Cut corner' })).toBeVisible();
  await paint.waitSettled();
  expect([await inkAt(paint, ...between), await inkAt(paint, 620 - 36, 200 + 36)]).toEqual([0, 255]);

  await page.reload();
  await paint.waitSettled();
  expect(await lines(paint)).toMatchObject([{ nodes: [{}, { corner: { radius: 60, kind: 'cut' } }, {}, {}] }]);
});

test('a curve is made fuller by the grip between its handles, the line staying smooth, as one step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false });
  await page.keyboard.press('u');
  await drag(paint, [420, 180], [620, 380]);
  await page.keyboard.press('p');
  await tap(paint, 620, 280);
  expect(await inkAt(paint, 600, 360)).toBe(0);
  // 22 px outside of the middle of the curve between the right end and the lowest point.
  await drag(paint, [606, 366], [626, 386]);
  expect(await inkAt(paint, 600, 360)).toBe(255);
  // The other curves are as they were.
  expect(await inkAt(paint, 600, 200)).toBe(0);
  const [line] = (await lines(paint))!;
  expect(line!.nodes.every(({ smooth }) => smooth)).toBe(true);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await inkAt(paint, 600, 360)).toBe(0);
});

test('the comb shows how much a line bends, is remembered, and has a handle snap to an even bend', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false });
  await page.keyboard.press('u');
  await drag(paint, [420, 180], [620, 380]);
  await page.keyboard.press('p');
  await tap(paint, 620, 280);
  const reach = 100 * (4 / 3) * (Math.SQRT2 - 1);
  // Red joins the teeth of both curves at the picked point, which are of one length for a circle.
  const jumps = async () => {
    const colors = await Promise.all(Array.from({ length: 40 }, (_, step) => presentedAt(paint, 632 + step, 280)));
    return colors.some(([red, green, blue]) => red! > 180 && green! < 90 && blue! < 110);
  };
  const comb = page.getByRole('toolbar', { name: 'Points' }).getByRole('button', { name: 'Curvature' });
  await drag(paint, [620, 280 + reach], [620, 380]);
  expect(await jumps()).toBe(false);
  await comb.click();
  await expect(comb).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(300, 560);
  await expect.poll(jumps).toBe(true);
  await drag(paint, [620, 380], [620, 280 + reach + 3]);
  await page.mouse.move(300, 560);
  await expect.poll(jumps).toBe(false);
  const [line] = (await lines(paint))!;
  const distances = line!.nodes.flatMap(({ x, y, in: before, out: after }) => [before!, after!].map((handle) => Math.hypot(handle.x - x, handle.y - y)));
  expect(Math.max(...distances) / Math.min(...distances)).toBeCloseTo(1, 2);

  await page.reload();
  await paint.waitSettled();
  expect(await page.evaluate(() => Object.values(localStorage).some((value) => value.includes('"comb":true')))).toBe(true);
});

test('points that a line can do without are cleaned away, as much as the slider says, and come back', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false });
  await page.keyboard.press('u');
  await drag(paint, [420, 180], [680, 440]);
  await page.keyboard.press('p');
  // Points on the round between its four, which it goes on as before with.
  for (const angle of [20, 45, 70, 200, 250]) {
    await tap(paint, 550 + 130 * Math.cos((angle * Math.PI) / 180), 310 + 130 * Math.sin((angle * Math.PI) / 180));
  }

  expect(await lines(paint)).toMatchObject([{ nodes: { length: 9 } }]);
  await page.getByRole('toolbar', { name: 'Points' }).getByRole('button', { name: 'Clean up points' }).click();
  const bar = page.getByRole('toolbar', { name: 'Clean up points' });
  await expect(bar.getByRole('status')).toHaveText('9 → 4 points');
  await expect(page.getByRole('toolbar', { name: 'Points', exact: true })).toHaveCount(0);
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 9 } }]);

  const slider = (await bar.getByRole('spinbutton', { name: 'Strength' }).boundingBox())!;
  const [x, y] = [slider.x + slider.width / 2, slider.y + slider.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 240, y, { steps: 8 });
  await expect(bar.getByRole('status')).toHaveText('9 → 2 points');
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
  await expect(bar.getByRole('status')).toHaveText('9 → 4 points');

  // The brush takes only the points it passes.
  await bar.getByRole('button', { name: 'Wipe points away' }).click();
  await expect(bar.getByRole('status')).toHaveText('Wipe over points');
  await drag(paint, [680, 350], [590, 445]);
  await expect(bar.getByRole('status')).toHaveText('9 → 6 points');
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 9 } }]);

  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await page.getByRole('toolbar', { name: 'Points' }).getByRole('button', { name: 'Clean up points' }).click();
  await bar.getByRole('button', { name: 'Keep it so' }).click();
  await paint.waitSettled();
  expect(await lines(paint)).toMatchObject([{ closed: true, nodes: { length: 4 } }]);
  expect([await inkAt(paint, 550 + 90, 310 + 90), await inkAt(paint, 550 + 95, 310 + 95)]).toEqual([255, 0]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await lines(paint)).toMatchObject([{ nodes: { length: 9 } }]);
});

test('a second tap on a selected shape opens its points', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [620, 340]);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Select shapes' }).click();
  await tap(paint, 520, 270);
  await expect(bar.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await tap(paint, 620, 270);
  await expect(page.getByRole('toolbar', { name: 'Points' })).toBeVisible();
});

async function tap(paint: PaintPage, x: number, y: number) {
  await paint.page.mouse.click(x, y);
  await paint.waitSettled();
}

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** The lines of the only path of the active layer. */
async function lines({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    const [shape] = layers.find(({ id }) => id === activeId)?.shapes ?? [];
    return shape?.geometry.kind === 'path' ? shape.geometry.subpaths : undefined;
  });
}

/** How opaque the paint is at a point of the page. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

/** The color the canvas shows at a point of the page, with what the editor draws over the drawing. */
async function presentedAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readPresentedPixels(rect)).data;
  }, [x, y]);
  return [...Buffer.from(data, 'base64')].slice(0, 3);
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
