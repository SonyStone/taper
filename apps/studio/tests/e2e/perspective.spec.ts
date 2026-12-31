// Covers: perspective
import { expect, test, type PaintPage } from './support/fixtures';

test('strokes follow the perspective guide, which is set up on the canvas and kept with the drawing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'brush.usePreset', { id: 'builtin:hard-ink' });
  const tile = page.locator('[data-part="ps-perspective"]').getByRole('button');
  const bar = page.getByRole('toolbar', { name: 'Perspective guide' });
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  const first = page.getByRole('button', { name: 'Vanishing point 1' });
  const center = await middle(first);

  // A shaky line towards the point runs straight to it: its end lies between the start and the point.
  const start = { x: center.x - 300, y: center.y + 200 };
  await line(paint, start, { x: start.x + 70, y: start.y - 40 }, { x: start.x + 150, y: start.y - 60 }, { x: start.x + 180, y: start.y - 150 });
  expect(await inkAt(paint, start.x + 90, start.y - 60)).toBe(255);
  expect(await inkAt(paint, start.x + 180, start.y - 150)).toBe(0);

  // The point goes where its handle is dragged, and the next line follows.
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x, center.y - 150, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await middle(first)).y).toBeCloseTo(center.y - 150, 0);
  const below = { x: center.x + 60, y: center.y + 150 };
  // From there the point is up and to the left, by 1 across for 5 up.
  await line(paint, below, { x: below.x - 10, y: below.y - 60 }, { x: below.x + 20, y: below.y - 150 });
  expect(await inkAt(paint, below.x - 20, below.y - 100)).toBe(255);

  // Without snapping the hand draws as ever.
  await bar.getByRole('button', { name: 'Lines follow the guide' }).click();
  await line(paint, { x: start.x, y: start.y - 260 }, { x: start.x + 60, y: start.y - 230 }, { x: start.x + 120, y: start.y - 260 });
  expect(await inkAt(paint, start.x + 30, start.y - 245)).toBe(255);
  await bar.getByRole('button', { name: 'Lines follow the guide' }).click();

  await bar.getByRole('button', { name: 'Two vanishing points' }).click();
  await expect(page.getByRole('button', { name: /^Vanishing point/ })).toHaveCount(2);
  await bar.getByRole('button', { name: 'Done setting up the guide' }).click();
  await expect(bar).toHaveCount(0);
  // The horizon is level through both points.
  const horizon = () => showsMark(paint, center.x + 100, center.y - 150);
  await expect.poll(horizon).toBe(true);
  await paint.waitSettled();

  await page.reload();
  await paint.waitSettled();
  await expect.poll(horizon).toBe(true);
  // A press on the button brings the handles back, and the bar puts the guide away.
  await tile.click();
  expect((await middle(first)).y).toBeCloseTo(center.y - 150, 0);
  await bar.getByRole('button', { name: 'Turn off the guide' }).click();
  await expect.poll(horizon).toBe(false);
  await expect(tile).toHaveAttribute('aria-pressed', 'false');
});

async function middle(target: ReturnType<PaintPage['page']['getByRole']>) {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function line(paint: PaintPage, start: { x: number; y: number }, ...points: { x: number; y: number }[]) {
  const { mouse } = paint.page;
  await mouse.move(start.x, start.y);
  await mouse.down();
  for (const point of points) {
    await mouse.move(point.x, point.y, { steps: 8 });
  }

  await mouse.up();
  await paint.waitSettled({ persisted: false });
}

/** How opaque the paint shows at a point of the page. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

/** Whether the canvas shows something else than its paper where nothing is painted. */
async function showsMark({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readPresentedPixels(rect)).data;
  }, [x, y]);
  return [...Buffer.from(data, 'base64')].slice(0, 3).some((value) => value < 235);
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
