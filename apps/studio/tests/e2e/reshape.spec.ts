import { expect, test, type PaintPage } from './support/fixtures';

test('the outline of a circle is pushed out and in by hand, each push a step of its own', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false, reach: 70 });
  await page.keyboard.press('u');
  await drag(paint, [440, 180], [680, 420]);
  await page.keyboard.press('r');
  await expect(page.locator('[data-handle]')).toHaveCount(0);
  expect(await inkAt(paint, 710, 300)).toBe(0);

  await drag(paint, [680, 300], [730, 300]);
  expect([await inkAt(paint, 720, 300), await inkAt(paint, 720, 350), await inkAt(paint, 450, 300)]).toEqual([255, 0, 255]);
  await drag(paint, [560, 180], [560, 240]);
  expect(await inkAt(paint, 560, 225)).toBe(0);
  const [shape] = (await shapes(paint))!;
  // Still few points, for the pen to go on with.
  expect(shape!.geometry.kind === 'path' && shape!.geometry.subpaths[0]!.nodes.length).toBeLessThan(16);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect([await inkAt(paint, 560, 225), await inkAt(paint, 720, 300)]).toEqual([255, 255]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await shapes(paint)).toMatchObject([{ geometry: { kind: 'ellipse' } }]);
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 8 });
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
