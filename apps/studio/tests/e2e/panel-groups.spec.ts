import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

const view = { width: 1280, height: 900 };

for (const hand of ['mouse', 'finger'] as const) {
  test(`the handle between two groups resizes them by the ${hand}, and only the dots move one`, async ({ paint }) => {
    const { page } = paint;
    await open(paint, 'photoshop');
    const drag = hand === 'mouse' ? byMouse(page) : await byFinger(page);
    const [colours, layers] = [page.locator('[data-panel="ps-color-panel"]'), page.locator('[data-panel="ps-layers-panel"]')];
    const before = await box(layers);
    const seam = page.locator('[data-wall-edge^="right:seam:"][data-seam-handle]');
    await expect(seam).toHaveCount(1);

    // Taken in its middle, where it shows, it is the size that changes and nothing is carried off.
    const from = await middle(seam.locator('span'));
    await drag(from, { x: from.x, y: from.y - 60 }, async () => {
      await expect.poll(async () => (await box(layers)).y).toBeCloseTo(before.y - 60);
      await expect(page.locator('[data-dock-name], [data-moving]')).toHaveCount(0);
    });
    expect(bottom(await box(layers))).toBeCloseTo(bottom(before));
    expect(bottom(await box(colours))).toBeLessThan((await box(layers)).y);

    await drag(await middle(layers.locator('[data-floating-grip]')), { x: 500, y: 300 });
    await expect(page.locator('[data-panel="ps-layers-panel"][data-floating]')).toHaveCount(1);
    expect(await strokes(page)).toBe(0);
  });
}

test('parts are made a group by the keys and by the button, which has a grip, and taken apart again', async ({ paint }) => {
  const { page } = paint;
  const tile = (id: string, kind: string, column: number, row: number, columns = 1, rows = 1) => ({ id, kind, cell: { column, row }, span: { columns, rows } });
  await open(paint, 'custom', [
    { id: 'loose', at: { x: 0.4, y: 0.3 }, parts: [tile('wheel', 'color:wheel', 0, 0, 6, 6), tile('hex', 'color:hex', 0, 6, 6)] },
    { id: 'other', at: { x: 0.05, y: 0.1 }, parts: [tile('undo', 'action:undo', 0, 0)] }
  ]);
  const [wheel, hex] = [page.locator('[data-part="wheel"]'), page.locator('[data-part="hex"]')];
  const group = page.locator('[data-panel][data-floating]');
  const before = [await box(wheel), await box(hex)];
  await expect(page.locator('[data-floating-grip]')).toHaveCount(0);

  await page.evaluate(() => window.__paintDebug!.dispatch('studio.editLayout', undefined));
  await expect(page.getByRole('button', { name: 'Group', exact: true })).toBeDisabled();
  const drag = byMouse(page);
  const select = () => drag({ x: before[0]!.x - 20, y: before[0]!.y - 30 }, { x: before[0]!.x + before[0]!.width + 20, y: bottom(before[1]!) + 20 });
  await select();
  await page.keyboard.press('Control+g');
  await expect(group.locator('[data-floating-grip]')).toHaveCount(1);
  await expect(group.locator('[data-part]')).toHaveCount(2);
  expect([await box(wheel), await box(hex)]).toEqual(before);

  await page.keyboard.press('Control+Shift+G');
  await expect(group).toHaveCount(0);
  expect([await box(wheel), await box(hex)]).toEqual(before);

  await page.getByRole('button', { name: 'Group', exact: true }).click();
  await expect(group).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Ungroup' })).toBeVisible();

  // Its grip moves it and, tapped, selects all of it again.
  await page.mouse.click(60, 700);
  await expect(page.getByRole('button', { name: 'Group', exact: true })).toBeDisabled();
  const grip = await middle(group.locator('[data-floating-grip]'));
  await page.mouse.click(grip.x, grip.y);
  await page.getByRole('button', { name: 'Keep as kit' }).click();
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('paint:workspace.kits')!).kits);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ floating: true, parts: [{ kind: 'color:wheel' }, { kind: 'color:hex' }] });
  await drag(grip, { x: grip.x + 100, y: grip.y + 50 });
  expect((await box(wheel)).x).toBeCloseTo(before[0]!.x + 100);

  await page.reload();
  await paint.waitSettled();
  await expect(group.locator('[data-floating-grip]')).toHaveCount(1);
});

test('a kit comes out of the box as a group: over the drawing, as a column at a wall, and as a tab', async ({ paint }) => {
  const { page } = paint;
  await open(paint, 'custom', [{ id: 'other', at: { x: 0.05, y: 0.1 }, parts: [{ id: 'undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }] }]);
  await page.evaluate(() => window.__paintDebug!.dispatch('studio.editLayout', undefined));
  const groups = page.locator('[data-panel][data-floating]');
  const docked = page.locator('[data-panel][data-docked]');

  await hold(page, 'Desktop color', { x: 600, y: 200 });
  await expect(page.locator('[data-moving] [data-part]')).toHaveCount(7);
  await page.mouse.up();
  await expect(groups.locator('[data-floating-grip]')).toHaveCount(1);
  await expect(page.getByRole('dialog', { name: 'Add parts' })).toHaveCount(0);
  const grip = await middle(groups.locator('[data-floating-grip]'));
  expect([grip.x, grip.y]).toEqual([expect.closeTo(600, 0), expect.closeTo(200, 0)]);

  await hold(page, 'Layers', { x: view.width - 90, y: 300 });
  await expect(page.locator('[data-dock-mark="area"]')).toHaveCount(1);
  await page.mouse.up();
  await expect(docked).toHaveCount(1);
  expect(bottom(await box(docked))).toBeCloseTo(view.height - 6);

  await hold(page, 'Procreate Colors', { x: view.width - 90, y: 500 });
  await page.mouse.up();
  await expect(docked.getByRole('tab')).toHaveCount(2);

  // Dropped on the way out of the box it leaves nothing behind.
  const stored = () => page.evaluate(() => localStorage.getItem('paint:workspace.board'));
  const board = await stored();
  await hold(page, 'OKLCH wheel', { x: 500, y: 600 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('[data-moving]')).toHaveCount(0);
  expect(await stored()).toBe(board);
});

/** Carries kit `name` out of the box to `to`, and keeps it held. */
async function hold(page: Page, name: string, to: Point) {
  const box = page.getByRole('dialog', { name: 'Add parts' });
  if (!(await box.isVisible())) {
    await page.getByRole('button', { name: 'Parts', exact: true }).click();
  }

  await box.getByRole('searchbox', { name: 'Search parts' }).fill(name);
  const tile = box.locator(`[title="Kit: ${name}"]`).first();
  await tile.scrollIntoViewIfNeeded();
  const from = await middle(tile);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
}

async function open(paint: PaintPage, active: string, panels: unknown[] = []) {
  await paint.page.setViewportSize(view);
  await paint.goto();
  await paint.page.evaluate(({ active, panels }) => {
    localStorage.setItem('paint:workspace.board', JSON.stringify({ version: 6, board: { panels } }));
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active }));
  }, { active, panels });
  await paint.page.reload();
  await paint.waitSettled();
}

const strokes = (page: Page) =>
  page.evaluate(() => window.__paintDebug!.getTrace().commands.filter(({ type }) => type === 'begin').length);

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Drag = (from: Point, to: Point, held?: () => Promise<void>) => Promise<void>;

const bottom = ({ y, height }: Box) => y + height;

async function box(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function middle(locator: Locator) {
  const { x, y, width, height } = await box(locator);
  return { x: x + width / 2, y: y + height / 2 };
}

function byMouse(page: Page): Drag {
  return async (from, to, held) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await held?.();
    await page.mouse.up();
  };
}

async function byFinger(page: Page): Promise<Drag> {
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: Point) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  return async (from, to, held) => {
    await touch('touchStart', from);
    for (const share of [0.25, 0.5, 0.75, 1]) {
      await touch('touchMove', { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share });
    }

    await held?.();
    await touch('touchEnd');
  };
}
