import type { Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/** A stack of panels over the drawing, each with a Close, `columns` cells wide. */
const names = ['Color', 'Adjustments', 'Brush library', 'Layers', 'Long history'];
const stack = (columns: number) => names.map((title) => ({
  id: title,
  at: { x: 0.4, y: 0.2 },
  floating: true,
  title,
  opener: 'elsewhere',
  stack: 'all',
  parts: [{ id: `${title}-size`, kind: 'value:size', cell: { column: 0, row: 0 }, span: { columns, rows: 1 } }]
}));

test('a double tap on a tab brings it in front and leaves it open, wherever its Close comes to lie', async ({ paint }) => {
  const { page } = paint;
  await open(paint, stack(7).slice(0, 2));
  const tab = page.getByRole('tab', { name: 'Adjustments' });
  const { x, y, width, height } = (await tab.boundingBox())!;
  const end = { x: x + width - 6, y: y + height / 2 };
  await page.mouse.dblclick(end.x, end.y);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab')).toHaveCount(2);

  // The Close is there, and takes a press of its own.
  const close = page.getByRole('button', { name: 'Close Adjustments' });
  expect((await close.boundingBox())!.x).toBeLessThan(end.x);
  await expect(async () => {
    await close.click({ timeout: 500 });
    await expect(tab).toHaveCount(0, { timeout: 200 });
  }).toPass();
  await expect(page.locator('[data-panel="Color"]')).toBeVisible();
});

test('a full header comes to every tab by way of its neighbors, and its dots stay free', async ({ paint }) => {
  const { page } = paint;
  await open(paint, stack(4));
  const bar = page.locator('[data-panel-bar]');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(names);

  for (const [index, name] of names.entries()) {
    if (index > 0) {
      // What shows of the next tab: its part before the dots.
      const [next, header] = [(await tabs.nth(index).boundingBox())!, (await bar.boundingBox())!];
      const right = Math.min(next.x + next.width, header.x + header.width - 28);
      expect(right - next.x).toBeGreaterThanOrEqual(23);
      await page.mouse.click((next.x + right) / 2, next.y + next.height / 2);
    }

    await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`[data-panel="${name}"]`)).toBeVisible();
  }

  // The dots still move all of them, with the last tab under nothing of theirs.
  const header = (await bar.boundingBox())!;
  await page.mouse.move(header.x + header.width - 12, header.y + header.height / 2);
  await page.mouse.down();
  await page.mouse.move(header.x + header.width - 12 - 200, header.y + header.height / 2 + 150, { steps: 6 });
  await page.mouse.up();
  await expect(tabs).toHaveText(names);
  await expect.poll(async () => (await bar.boundingBox())!.x).toBeLessThan(header.x - 100);
});

test('a slider goes in finer steps farther beside it', async ({ paint }) => {
  const { page } = paint;
  await open(paint, [
    { ...stack(6)[0]!, parts: [{ id: 'flow', kind: 'value:brush:flow', cell: { column: 0, row: 0 }, span: { columns: 6, rows: 1 } }] }
  ]);
  const slider = page.locator('[data-part="flow"]').getByRole('slider');
  const { x, y, width, height } = (await slider.boundingBox())!;
  const value = async () => Number(await slider.getAttribute('aria-valuenow'));
  const middle = y + height / 2;
  await page.mouse.move(x + width * 0.2, middle);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.4, middle, { steps: 4 });
  const near = await value();
  expect(near).toBeCloseTo(40, -1);

  // As far again as it is thick and 180 px more, a movement counts for a quarter.
  await page.mouse.move(x + width * 0.4, middle + height + 180);
  expect(await value()).toBe(near);
  await page.mouse.move(x + width * 0.8, middle + height + 180, { steps: 4 });
  expect(Math.abs((await value()) - near - 10)).toBeLessThanOrEqual(1);
  await page.mouse.up();
});

async function open(paint: PaintPage, panels: readonly object[]) {
  const { page } = paint;
  await page.setViewportSize({ width: 1280, height: 900 });
  await paint.goto();
  await store(page, panels);
  await page.reload();
  await paint.waitSettled();
  await expect(page.locator('[data-panel-bar]')).toBeVisible();
}

const store = (page: Page, panels: readonly object[]) =>
  page.evaluate((board) => {
    localStorage.setItem('paint:workspace.board', JSON.stringify({ version: 6, board: { panels: board } }));
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'custom' }));
  }, panels);
