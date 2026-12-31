// Covers: shapes
import { expect, test, type PaintPage } from './support/fixtures';

test('shapes selected with a box become one, as one undo step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [600, 340]);
  await dispatch(paint, 'shape.configure', { kind: 'ellipse' });
  await drag(paint, [540, 240], [700, 400]);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  const combine = bar.getByRole('button', { name: 'Combine shapes' });
  await expect(combine).toHaveCount(0);

  await bar.getByRole('button', { name: 'Select shapes' }).click();
  await drag(paint, [400, 180], [720, 420]);
  await combine.click();
  await page.getByRole('menuitem', { name: 'Subtract from the lowest' }).click();
  await expect.poll(() => shapes(paint)).toMatchObject([{ geometry: { kind: 'path', subpaths: [{ closed: true }] } }]);
  await paint.waitSettled();
  // The rectangle without the ellipse, which took its corner.
  expect([await inkAt(paint, 440, 220), await inkAt(paint, 590, 320), await inkAt(paint, 640, 320)]).toEqual([255, 0, 0]);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect((await shapes(paint))?.map(({ geometry }) => geometry.kind)).toEqual(['rect', 'ellipse']);
  expect(await inkAt(paint, 640, 320)).toBe(255);

  // Shapes that share nothing stay, and the editor says why.
  await drag(paint, [620, 320], [860, 420]);
  await drag(paint, [400, 180], [960, 520]);
  await combine.click();
  await page.getByRole('menuitem', { name: 'Keep the overlap' }).click();
  await expect(page.getByText('Nothing would be left of these shapes.')).toBeVisible();
  expect(await shapes(paint)).toHaveLength(2);
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** The shapes of the active layer. */
async function shapes({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)?.shapes;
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

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
