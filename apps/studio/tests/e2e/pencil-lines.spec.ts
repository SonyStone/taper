// Covers: pencil, shapes
import { expect, test, type PaintPage } from './support/fixtures';

test('lines drawn by hand are clean paths, none lost when one follows another at once, and their tails are cut', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.keyboard.press('n');
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await expect(bar.getByRole('button', { name: 'Pencil', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // A frame of four lines that go past each other.
  for (const [from, to] of [[[400, 200], [660, 200]], [[640, 180], [640, 420]], [[660, 400], [400, 400]], [[420, 420], [420, 180]]] as const) {
    await draw(paint, from, to);
  }

  await paint.waitSettled();
  const lines = await shapes(paint);
  expect(lines).toHaveLength(4);
  expect(lines!.every(({ geometry }) => geometry.kind === 'path' && geometry.subpaths[0]!.nodes.length <= 3)).toBe(true);
  expect(await inkAt(paint, 406, 200)).toBe(255);

  await bar.getByRole('button', { name: 'Cut lines' }).click();
  for (const [from, to] of [
    [[408, 190], [408, 210]], [[410, 188], [430, 188]], [[650, 190], [650, 210]], [[630, 188], [650, 188]],
    [[650, 390], [650, 410]], [[630, 412], [650, 412]], [[408, 390], [408, 410]], [[410, 412], [430, 412]]
  ] as const) {
    await draw(paint, from, to);
    await paint.waitSettled();
  }

  expect(await shapes(paint)).toMatchObject([{ geometry: { kind: 'path', subpaths: [{ closed: true }] } }]);
  expect([await inkAt(paint, 402, 200), await inkAt(paint, 520, 200)]).toEqual([0, 255]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(await shapes(paint)).toMatchObject([{ geometry: { subpaths: [{ closed: false }] } }]);
});

async function draw({ page: { mouse } }: PaintPage, from: readonly [number, number], to: readonly [number, number]) {
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 12 });
  await mouse.up();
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
