// Covers: shapes
import { expect, test, type PaintPage } from './support/fixtures';

/** The shapes of a layer under it in the layers strip. */

test('a drawing of many shapes lists only those in view, and selects, reveals and reorders them', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  // 400 squares in rows of 20, 24 px apart, from the bottom of the layer on.
  const squares = Array.from({ length: 400 }, (_, index) =>
    `<rect id="s${index}" x="${(index % 20) * 24}" y="${Math.floor(index / 20) * 24}" width="20" height="20" fill="#${(index * 40000).toString(16).padStart(6, '0')}"/>`);
  await place(paint, 'Squares.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" width="480" height="480">${squares.join('')}</svg>`);
  const strip = page.locator('[data-layers-strip]');
  const rows = strip.locator('[data-shape-row]');
  await expect(rows).toHaveCount(0);

  await strip.getByRole('button', { name: 'Shapes of Squares' }).click();
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeLessThan(60);
  const ids = await order(paint);
  // Topmost first, and the lowest at the end of the list.
  expect(await rows.first().getAttribute('data-shape-row')).toBe(ids.at(-1));
  await strip.getByRole('list', { name: 'Layers' }).evaluate((list) => { list.scrollTop = list.scrollHeight; });
  const lowest = strip.locator(`[data-shape-row="${ids[0]}"]`);
  await expect(lowest).toBeInViewport();

  // A tap on a row selects on the canvas, whatever tool is chosen, and the list stays where it is.
  await dispatch(paint, 'tool.choose', { tool: 'brush' });
  await lowest.click();
  await expect(lowest).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-handle="1,1"]')).toBeVisible();
  await expect(lowest).toBeInViewport();

  // Over the next one but one by a drag, as one undo step.
  const { x, y } = await middle(lowest);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 3 });
  await page.mouse.move(x, y - 28 * 2 - 8, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => order(paint)).toEqual([ids[1], ids[2], ids[0], ...ids.slice(3)]);
  await dispatch(paint, 'history.undo');
  await expect.poll(() => order(paint)).toEqual(ids);

  // To the front from the keyboard, where the list follows it.
  await page.keyboard.press('ControlOrMeta+Shift+BracketRight');
  await expect.poll(async () => (await order(paint)).at(-1)).toBe(ids[0]);
  await expect(lowest).toBeInViewport();
  await expect(rows.first()).toHaveAttribute('data-shape-row', ids[0]!);
});

async function place(paint: PaintPage, name: string, text: string) {
  await paint.page.evaluate(async ([name, text]) => {
    await window.__paintDebug!.dispatch('file.placeImage', { file: new File([text!], name!, { type: 'image/svg+xml' }) }).catch(() => undefined);
  }, [name, text]);
  await paint.waitSettled();
}

async function middle(locator: ReturnType<PaintPage['page']['locator']>) {
  const { x, y, width, height } = (await locator.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** The ids of the shapes of the active layer, bottom to top. */
async function order({ page }: PaintPage): Promise<string[]> {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)!.shapes!.map(({ id }) => id);
  });
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
