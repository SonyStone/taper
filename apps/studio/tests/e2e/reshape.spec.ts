// Covers: pencil, reshape, shapes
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

test('a brush smooths an outline and thickens its line where it rubs them', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: true, width: 10, radius: 0, reach: 60 });
  await page.keyboard.press('u');
  await drag(paint, [440, 180], [680, 420]);
  await page.keyboard.press('r');
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'What the brush does' }).click();
  await page.getByRole('menuitemradio', { name: 'Smooth' }).click();
  for (let round = 0; round < 4; round++) {
    await drag(paint, [700, 160], [660, 200]);
  }

  // The corner is gone and the one across from it is not.
  expect([await inkAt(paint, 681, 179), await inkAt(paint, 439, 421)]).toEqual([0, 255]);

  await bar.getByRole('button', { name: 'What the brush does' }).click();
  await page.getByRole('menuitemradio', { name: 'Thicken the line' }).click();
  expect(await inkAt(paint, 690, 320)).toBe(0);
  await drag(paint, [680, 270], [680, 370]);
  await drag(paint, [680, 370], [680, 270]);
  expect([await inkAt(paint, 690, 320), await inkAt(paint, 690, 410)]).toEqual([255, 0]);
  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await inkAt(paint, 690, 320)).toBe(0);
});

test('the brush twirls and blows up what is around the press', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0, reach: 80 });
  await page.keyboard.press('u');
  await drag(paint, [440, 180], [680, 420]);
  await page.keyboard.press('r');
  const choose = async (name: string) => {
    await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'What the brush does' }).click();
    await page.getByRole('menuitemradio', { name }).click();
  };
  await choose('Twirl');
  await drag(paint, [680, 420], [760, 420]);
  // The corner is turned by a quarter, so that the paint beside it lies above on the right.
  expect([await inkAt(paint, 690, 410), await inkAt(paint, 670, 410), await inkAt(paint, 450, 190)]).toEqual([255, 0, 255]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  await choose('Pinch');
  await drag(paint, [650, 300], [730, 300]);
  expect([await inkAt(paint, 692, 300), await inkAt(paint, 692, 200)]).toEqual([255, 0]);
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
