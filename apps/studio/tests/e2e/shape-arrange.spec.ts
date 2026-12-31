// Covers: shapes
import { expect, test, type PaintPage } from './support/fixtures';

test('a shape goes under another one on the canvas and in the pixels, and back with undo', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [560, 340]);
  await dispatch(paint, 'color.set', { color: '#0000ff' });
  // From its free corner: a drag that starts on the selected shape moves that.
  await drag(paint, [640, 400], [500, 260]);
  expect(await colorAt(paint, 530, 300)).toEqual([0, 0, 255, 255]);
  const [red, blue] = await order(paint);

  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Arrange shapes' }).click();
  const back = page.getByRole('menuitem', { name: 'To the back' });
  await expect(page.getByRole('menuitem', { name: 'Forward' })).toBeDisabled();
  await back.click();
  await expect.poll(() => order(paint)).toEqual([blue, red]);
  await paint.waitSettled();
  expect(await colorAt(paint, 530, 300)).toEqual([255, 0, 0, 255]);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect([await order(paint), await colorAt(paint, 530, 300)]).toEqual([[red, blue], [0, 0, 255, 255]]);

  await page.keyboard.press('ControlOrMeta+BracketLeft');
  await expect.poll(() => order(paint)).toEqual([blue, red]);
  await paint.waitSettled();
  // The pixels of the layer, which files and other tools take, were drawn anew as well.
  await dispatch(paint, 'layer.rasterize', { id: await page.evaluate(() => window.__paintDebug!.getState().activeId) });
  await paint.waitSettled();
  expect(await order(paint)).toBeUndefined();
  expect(await colorAt(paint, 530, 300)).toEqual([255, 0, 0, 255]);
});

test('selected shapes are lined up from the menu as one undo step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [480, 260]);
  await drag(paint, [520, 300], [580, 360]);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Select shapes' }).click();
  await drag(paint, [400, 180], [600, 380]);
  await bar.getByRole('button', { name: 'Arrange shapes' }).click();
  await expect(page.getByRole('menuitem', { name: 'Even gaps side to side' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Align tops' }).click();
  await paint.waitSettled();
  expect([await colorAt(paint, 550, 230), await colorAt(paint, 550, 330)].map((color) => color[3])).toEqual([255, 0]);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect([await colorAt(paint, 550, 230), await colorAt(paint, 550, 330)].map((color) => color[3])).toEqual([0, 255]);
});

test('a dragged shape snaps to another one until that is switched off in the menu', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [500, 280]);
  await drag(paint, [600, 400], [640, 440]);
  // Its top within a few pixels of that of the first one.
  await drag(paint, [620, 420], [680, 224]);
  const tops = async () => (await matrices(paint)).map(([, , , , , y]) => y);
  const [first, second] = await tops();
  expect(second).toBe(first);

  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Arrange shapes' }).click();
  const snaps = page.getByRole('menuitemcheckbox', { name: 'Snap to others' });
  await expect(snaps).toBeChecked();
  await snaps.click();
  await expect(snaps).not.toBeChecked();
  await page.keyboard.press('Escape');
  await drag(paint, [680, 220], [690, 223]);
  expect(await tops()).toEqual([first, first! + 3]);
});

test('the box goes along a path drawn at an angle, whose side then stretches that way, and stays along shapes turned together', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'pen', penFilled: true, penStroked: false });
  await page.keyboard.press('u');
  for (const [x, y] of [[420, 200], [580, 320], [556, 352], [396, 232], [420, 200]] as const) {
    await page.mouse.click(x, y);
  }

  await paint.waitSettled();
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Select shapes' }).click();
  await bar.getByRole('button', { name: 'Arrange shapes' }).click();
  const along = page.getByRole('menuitemcheckbox', { name: 'Box along the shape' });
  await along.click();
  await expect(along).toBeChecked();
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  expect((await matrices(paint))[0]!.slice(0, 2)).toEqual([expect.closeTo(0.8, 2), expect.closeTo(0.6, 2)]);
  const inks = async (points: [number, number][]) => Promise.all(points.map(async ([x, y]) => (await colorAt(paint, x, y))[3]! > 0));
  const places: [number, number][] = [[488, 276], [638, 386], [620, 330], [500, 330]];
  expect(await inks(places)).toEqual([true, false, false, false]);
  await pull(paint, '1,0', [80, 60]);
  expect(await inks(places)).toEqual([true, true, false, false]);

  // A second one, and both turned: their box keeps the turn.
  await dispatch(paint, 'shape.duplicate');
  await dispatch(paint, 'shape.setSeveral', { on: true });
  await page.mouse.click(425, 215);
  await expect.poll(async () => (await order(paint)).length).toBe(2);
  const turn = (await page.getByLabel('Turn the shape').boundingBox())!;
  const at = [turn.x + turn.width / 2, turn.y + turn.height / 2] as const;
  await drag(paint, [...at], [at[0] + 60, at[1] + 60]);
  const [a, b] = (await matrices(paint))[0]!;
  const corners = await Promise.all(['-1,-1', '1,-1'].map(async (name) => (await page.locator(`[data-handle="${name}"]`).boundingBox())!));
  expect(Math.atan2(corners[1]!.y - corners[0]!.y, corners[1]!.x - corners[0]!.x)).toBeCloseTo(Math.atan2(b, a), 2);
});

/** Drags a handle of the selected shape by CSS pixels. */
async function pull(paint: PaintPage, handle: string, [dx, dy]: [number, number]) {
  const { x, y, width, height } = (await paint.page.locator(`[data-handle="${handle}"]`).boundingBox())!;
  await drag(paint, [x + width / 2, y + height / 2], [x + width / 2 + dx, y + height / 2 + dy]);
}

async function matrices({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)!.shapes!.map(({ matrix }) => matrix);
  });
}

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** The ids of the shapes of the active layer, bottom to top. */
async function order({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)?.shapes?.map(({ id }) => id);
  }) as Promise<[string, string]>;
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
