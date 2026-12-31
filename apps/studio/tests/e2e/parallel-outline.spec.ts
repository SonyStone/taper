// Covers: parallel, shapes
import { expect, test, type PaintPage } from './support/fixtures';

test('an outline beside a shape follows the pen, and is kept as a shape of its own', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#c02040' });
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0, width: 4 });
  await page.keyboard.press('u');
  await drag(paint, [520, 260], [660, 360]);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Parallel outline' }).click();
  const own = page.getByRole('toolbar', { name: 'Parallel outline' });
  await expect(own.getByRole('spinbutton', { name: 'Distance' })).toBeVisible();
  await expect(bar).toHaveCount(0);

  // It goes where the pen is, and nothing is in the drawing yet.
  await drag(paint, [690, 310], [710, 310]);
  await own.getByRole('button', { name: 'Pointed corners' }).click();
  const outline = page.locator('path[data-drawing]');
  await expect.poll(async () => (await outline.boundingBox())!.width).toBeCloseTo(240, -1);
  expect(await kinds(paint)).toEqual(['rect']);
  await own.getByRole('button', { name: 'Keep the outline' }).click();
  await expect.poll(() => kinds(paint)).toEqual(['path', 'rect']);
  await expect(outline).toHaveCount(0);
  await expect(bar).toBeVisible();
  await paint.waitSettled();
  expect([await inkAt(paint, 710, 310), await inkAt(paint, 685, 310), await inkAt(paint, 590, 310)]).toEqual([255, 0, 255]);

  // One undo step takes it back; one that is dropped leaves none.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => kinds(paint)).toEqual(['rect']);
  await page.mouse.click(590, 310);
  await bar.getByRole('button', { name: 'Parallel outline' }).click();
  await expect(outline).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(outline).toHaveCount(0);
  await expect(bar).toBeVisible();
  expect(await kinds(paint)).toEqual(['rect']);
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** The kinds of all shapes, bottom to top. */
function kinds({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.flatMap(({ shapes = [] }) => shapes.map(({ geometry }) => geometry.kind)));
}

/** How opaque the paint is at a point of the page. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
