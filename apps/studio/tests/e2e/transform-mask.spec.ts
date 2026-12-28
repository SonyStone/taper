import { expect, test, type PaintPage } from './support/fixtures';

/** A layer's linked mask goes with it: what shows while the layer moves is what it becomes. */

const at = { x: 520, y: 360 };

test('a linked mask moves, turns and bends with its layer in one undo step, as the preview showed', async ({ paint }) => {
  await maskedBar(paint);
  const { page } = paint;
  const before = await picture(paint);
  // The bar's left half is hidden, its right one is not.
  expect([await inkAt(paint, at.x - 60, at.y), await inkAt(paint, at.x + 60, at.y)]).toEqual([0, 255]);

  for (const change of [
    () => drag(paint, at, { x: at.x + 37, y: at.y + 60 }),
    () => dispatch(paint, 'transform.editPreview', { action: 'rotate' }),
    async () => {
      await page.getByRole('button', { name: 'Warp', exact: true }).click();
      const point = (await page.locator('[aria-label="Warp point"]').nth(5).boundingBox())!;
      const from = { x: point.x + point.width / 2, y: point.y + point.height / 2 };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 60, from.y - 30, { steps: 6 });
      await page.mouse.up();
    }
  ]) {
    await dispatch(paint, 'transform.toggle');
    await change();
    await paint.waitSettled({ persisted: false });
    const shown = await picture(paint);
    await page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true }).click();
    await paint.waitSettled();
    // Resampling the pixels through the mask or each of them alone differs only along its edges.
    expect(difference(shown, await picture(paint))).toBeLessThan(0.02);
  }

  // The hidden half is still there under the mask.
  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'history.undo');
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(difference(before, await picture(paint))).toBe(0);
});

test('a stamped copy shows what the linked mask leaves, over a layer that keeps its mask', async ({ paint }) => {
  await maskedBar(paint);
  await dispatch(paint, 'transform.toggle');
  await dispatch(paint, 'transform.stamp');
  await drag(paint, at, { x: at.x - 40, y: at.y + 60 });
  await paint.waitSettled({ persisted: false });
  const shown = await picture(paint);
  expect([await inkAt(paint, at.x - 60, at.y), await inkAt(paint, at.x + 60, at.y)]).toEqual([0, 255]);
  await dispatch(paint, 'transform.confirm');
  await paint.waitSettled();
  expect(difference(shown, await picture(paint))).toBeLessThan(0.02);
  const { layers } = await state(paint);
  expect(layers.map(({ hasMask }) => hasMask).sort()).toEqual([false, true]);
});

/** A bar of paint around `at` whose left half a mask hides, painted with the mask as the target. */
async function maskedBar(paint: PaintPage) {
  await paint.goto();
  await dispatch(paint, 'brush.usePreset', { id: 'builtin:hard-ink' });
  await dispatch(paint, 'brush.setSize', { size: 80 });
  await line(paint, { x: at.x - 100, y: at.y }, { x: at.x + 100, y: at.y });
  await dispatch(paint, 'layer.addMask');
  await dispatch(paint, 'layer.setMaskPaint', { paint: 'hide' });
  await dispatch(paint, 'brush.setSize', { size: 200 });
  await line(paint, { x: at.x - 100, y: at.y - 60 }, { x: at.x - 100, y: at.y + 60 });
  await paint.waitSettled();
}

async function line(paint: PaintPage, from: typeof at, to: typeof at) {
  const { mouse } = paint.page;
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(to.x, to.y, { steps: 8 });
  await mouse.up();
  await paint.waitSettled({ persisted: false });
}

async function drag(paint: PaintPage, from: typeof at, to: typeof at) {
  const { mouse } = paint.page;
  await expect(paint.page.getByRole('toolbar', { name: 'Transform actions' })).toBeVisible();
  await mouse.move(from.x + 14, from.y + 5);
  await mouse.down();
  await mouse.move(to.x + 14, to.y + 5, { steps: 6 });
  await mouse.up();
}

/** The drawing as the canvas shows it, without paper or overlays. */
async function picture({ page }: PaintPage) {
  return Buffer.from(await page.evaluate(async () => (await window.__paintDebug!.readComposedPixels()).data), 'base64');
}

/** The share of the painted pixels that differ by more than a rounding. */
function difference(a: Buffer, b: Buffer) {
  let painted = 0;
  let differ = 0;
  for (let index = 0; index < a.length; index += 4) {
    painted += a[index + 3] || b[index + 3] ? 1 : 0;
    differ += [0, 1, 2, 3].some((channel) => Math.abs(a[index + channel]! - b[index + channel]!) > 8) ? 1 : 0;
  }

  return differ / painted;
}

/** How opaque the paint shows at a point of the page. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
