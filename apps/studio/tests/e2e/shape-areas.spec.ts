// Covers: areas, shape-modes, shapes
import { expect, test, type PaintPage } from './support/fixtures';

/** What lies between outlines is filled, joined and cut away. */

test('an area between lines is filled under them, with a gap closed, and painted anew by the next tap', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#000000' });
  await dispatch(paint, 'shape.configure', { kind: 'line', width: 10 });
  await page.keyboard.press('u');
  await drag(paint, [440, 200], [700, 200]);
  await drag(paint, [660, 160], [660, 420]);
  await drag(paint, [700, 380], [440, 380]);
  // The last one ends 14 px short of the first.
  await drag(paint, [480, 420], [480, 214]);

  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await page.keyboard.press('k');
  await dispatch(paint, 'shape.configure', { areas: 'fill', gap: 8 });
  await page.mouse.click(570, 290);
  await paint.waitSettled();
  expect(await shapes(paint)).toHaveLength(4);
  await dispatch(paint, 'shape.configure', { gap: 20 });
  await page.mouse.click(570, 290);
  await expect.poll(() => shapes(paint)).toHaveLength(5);
  await paint.waitSettled();
  expect((await shapes(paint))[0]).toMatchObject({ fill: '#ff0000', geometry: { kind: 'path', subpaths: [{ closed: true, nodes: { length: 4 } }] } });
  // Up to the line, which lies over it, and not beyond.
  expect([await colorAt(paint, 570, 290), await colorAt(paint, 570, 200), await colorAt(paint, 570, 190)]).toEqual([[255, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 0]]);

  await dispatch(paint, 'color.set', { color: '#0000ff' });
  await page.mouse.click(570, 290);
  await expect.poll(() => colorAt(paint, 570, 290)).toEqual([0, 0, 255, 255]);
  expect(await shapes(paint)).toHaveLength(5);
  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect([await shapes(paint), await colorAt(paint, 570, 290)]).toMatchObject([{ length: 4 }, [0, 0, 0, 0]]);
});

test('parts of shapes are joined with a sweep and cut away with a tap, each as one undo step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0, snaps: false });
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [600, 340]);
  await dispatch(paint, 'color.set', { color: '#0000ff' });
  await drag(paint, [700, 420], [520, 280]);
  await page.keyboard.press('k');
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Cut areas away' }).click();
  await page.mouse.click(560, 310);
  await expect.poll(async () => (await shapes(paint)).map(({ geometry }) => geometry.kind)).toEqual(['path', 'path']);
  await paint.waitSettled();
  expect([await colorAt(paint, 560, 310), await colorAt(paint, 450, 220), await colorAt(paint, 680, 400)]).toEqual([[0, 0, 0, 0], [255, 0, 0, 255], [0, 0, 255, 255]]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();

  await bar.getByRole('button', { name: 'Join areas' }).click();
  await drag(paint, [450, 220], [680, 400]);
  await expect.poll(() => shapes(paint)).toHaveLength(1);
  await paint.waitSettled();
  expect((await shapes(paint))[0]).toMatchObject({ geometry: { subpaths: [{ nodes: { length: 8 } }] } });
  expect(await colorAt(paint, 450, 220)).toEqual(await colorAt(paint, 680, 400));
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await shapes(paint)).toHaveLength(2);
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 8 });
  await mouse.up();
  await paint.waitSettled();
}

/** The shapes of the active layer, bottom to top. */
async function shapes({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)?.shapes ?? [];
  });
}

async function colorAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return [...Buffer.from(data, 'base64').subarray(0, 4)];
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
