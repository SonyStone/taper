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
