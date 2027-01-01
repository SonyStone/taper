import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

const at = { x: 640, y: 360 };

test('a panel dragged out of the pen menu stays over the drawing until it is closed', async ({ paint }) => {
  const { page } = paint;
  await zen(paint);
  const layers = await keep(page, 'pen-layers', { x: 820, y: 80 });
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);

  // It stays through strokes, a reload and a visit to another workspace, which does not have it.
  await stroke(page, { x: 300, y: 300 }, { x: 420, y: 340 });
  await expect(layers).toBeVisible();
  await page.reload();
  await paint.waitSettled();
  await expect(layers).toBeVisible();
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-panel="ps-tools"]')).toBeVisible();
  await expect(layers).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(layers).toBeVisible();

  // Its parts work, and moving it again keeps it one panel.
  await layers.getByRole('button', { name: 'New layer' }).click();
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(2);
  await drag(page, await middle(header(layers)), { x: 400, y: 100 });
  await expect(layers).toHaveCount(1);
  expect((await layers.boundingBox())!.x).toBeLessThan(420);

  // The button it came from closes it too, as Close does.
  await call(page, 'pen-layers');
  await expect(layers).toHaveCount(0);
});

test('a kept panel stretches by its edges, buttons aside, and its folder opens as it was closed', async ({ paint }) => {
  const { page } = paint;
  await zen(paint);
  const layers = await keep(page, 'pen-layers', { x: 700, y: 80 });
  const strip = layers.locator('[data-part-kind="layers:strip"]');
  const button = layers.locator('[data-part-kind="layers:adjust"]');
  const before = { panel: await box(layers), strip: await box(strip), button: await box(button) };

  await drag(page, await middle(layers.locator('[data-panel-edge="1,1"]')), { x: 72, y: 108 }, true);
  const larger = { panel: await box(layers), strip: await box(strip), button: await box(button) };
  expect(larger.panel).toEqual({ ...before.panel, width: before.panel.width + 72, height: before.panel.height + 108 });
  expect(larger.strip.width).toBeCloseTo(before.strip.width + 72);
  expect(larger.strip.height).toBeCloseTo(before.strip.height + 108);
  expect([larger.button.width, larger.button.height]).toEqual([before.button.width, before.button.height]);
  expect(larger.button.x).toBeCloseTo(before.button.x + 72);

  // By the left edge the right one stays, and Escape gives the size back.
  const left = await middle(layers.locator('[data-panel-edge="-1,0"]'));
  await drag(page, left, { x: 36, y: 0 }, true);
  const narrower = await box(layers);
  expect(narrower.x).toBeCloseTo(larger.panel.x + 36);
  expect(narrower.x + narrower.width).toBeCloseTo(larger.panel.x + larger.panel.width);
  await page.mouse.move(left.x + 36, left.y);
  await page.mouse.down();
  await page.mouse.move(left.x - 72, left.y, { steps: 4 });
  await expect.poll(async () => (await box(layers)).width).toBeGreaterThan(narrower.width);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await box(layers)).toEqual(narrower);

  await layers.getByRole('button', { name: 'Close Layers' }).click();
  await expect(layers).toHaveCount(0);
  await call(page, 'pen-layers');
  await expect.poll(async () => (await box(page.locator('[data-panel="pen-layers-panel"]'))).width).toBeCloseTo(narrower.width);
});

test('panels carried onto one another become tabs, which show, change places and come out again', async ({ paint }) => {
  const { page } = paint;
  await zen(paint);
  const layers = await keep(page, 'pen-layers', { x: 250, y: 80 });
  const color = await keep(page, 'pen-color', { x: 760, y: 80 });
  const target = await box(header(layers));
  await drag(page, await middle(header(color)), { x: target.x + target.width - 50, y: target.y + 14 });

  const panel = page.locator('[data-panel][data-floating]');
  const tab = (name: string) => panel.getByRole('tab', { name });
  await expect(panel).toHaveCount(1);
  await expect(panel.getByRole('tab')).toHaveText(['Layers', 'Color']);
  await expect(tab('Color')).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator('[data-part-kind="color:wheel"]')).toBeVisible();

  await tab('Layers').click();
  await expect(panel.locator('[data-part-kind="layers:strip"]')).toBeVisible();
  await expect(panel.locator('[data-part-kind="color:wheel"]')).toHaveCount(0);

  // Along the header a tab changes its place, and the stack moves as one by the rest of it.
  const first = await middle(tab('Layers'));
  await drag(page, first, { x: 150, y: 0 }, true);
  await expect(panel.getByRole('tab')).toHaveText(['Color', 'Layers']);

  // Taken out, a panel is by itself again, and so is the one left.
  await drag(page, await middle(tab('Color')), { x: 760, y: 200 });
  await expect(panel).toHaveCount(2);
  await expect(page.getByRole('tab')).toHaveCount(0);

  await drag(page, await middle(header(color)), await middle(header(layers)));
  await expect(panel).toHaveCount(1);
  // Close holds its tab too, and closes only when it is let go where it was pressed. The dots take both along.
  await drag(page, await middle(panel.getByRole('button', { name: 'Close Color' })), { x: 760, y: 300 });
  await expect(panel).toHaveCount(2);
  await drag(page, await middle(header(color)), await middle(header(layers)));
  await expect(panel).toHaveCount(1);
  const stack = await box(panel);
  await drag(page, { x: stack.x + stack.width - 16, y: stack.y + 20 }, { x: 40, y: 60 }, true);
  await expect(panel.getByRole('tab')).toHaveCount(2);
  const moved = await box(panel);
  expect([moved.x, moved.y]).toEqual([expect.closeTo(stack.x + 40), expect.closeTo(stack.y + 60)]);
  await panel.getByRole('button', { name: 'Close Color' }).click();
  await expect(layers).toHaveCount(1);
  await expect(color).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
});

test('a finger takes a panel out and stretches it, and tabs work while the layout is edited', async ({ paint }) => {
  const { page } = paint;
  await zen(paint);
  const client = await page.context().newCDPSession(page);
  const swipe = async (from: { x: number; y: number }, by: { x: number; y: number }) => {
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', part?: number) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: part === undefined ? [] : [{ x: from.x + by.x * part, y: from.y + by.y * part }]
      });
    await touch('touchStart', 0);
    for (const part of [0.25, 0.5, 0.75, 1]) {
      await touch('touchMove', part);
    }

    await touch('touchEnd');
  };
  const panel = page.locator('[data-panel][data-floating]');
  await call(page, 'pen-layers');
  await swipe(await middle(header(page.locator('[data-panel="pen-layers-panel"]'))), { x: -300, y: -40 });
  await expect(panel).toHaveCount(1);
  const { width, height } = await box(panel);
  await swipe(await middle(panel.locator('[data-panel-edge="1,1"]')), { x: 72, y: 36 });
  await expect.poll(async () => (await box(panel)).width).toBeCloseTo(width + 72);
  expect((await box(panel)).height).toBeCloseTo(height + 36);

  const color = await keep(page, 'pen-color', { x: 900, y: 80 });
  await drag(page, await middle(header(color)), await middle(header(panel.first())));
  await expect(panel.getByRole('tab', { name: 'Color' })).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => window.__paintDebug!.dispatch('studio.editLayout', undefined));
  const tab = await middle(panel.getByRole('tab', { name: 'Layers' }));
  await page.mouse.click(tab.x, tab.y);
  await expect(panel.locator('[data-part-kind="layers:strip"]')).toBeVisible();
  await drag(page, tab, { x: 900, y: 120 });
  await expect(panel).toHaveCount(2);
});

async function zen(paint: PaintPage) {
  await paint.goto();
  await paint.page.mouse.move(at.x, at.y);
  await paint.page.keyboard.press('Tab');
  // The note of the first visit goes with a press.
  await expect(paint.page.locator('[data-panel="zen-menu"]')).toBeVisible();
}

/** Calls the pen menu to the middle and presses `part` of it, which opens its folder. */
async function call(page: Page, part: string) {
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator(`[data-part="${part}"]`).getByRole('button').first().click();
}

/** Drags the folder of `part` out of the pen menu by its header to `to`; gives the panel it leaves there. */
async function keep(page: Page, part: string, to: { x: number; y: number }) {
  await call(page, part);
  const folder = page.locator(`[data-panel="${part}-panel"]`);
  await expect(folder).toBeVisible();
  await drag(page, await middle(header(folder)), to);
  await expect(folder).toHaveCount(0);
  const kind = part === 'pen-layers' ? 'layers:strip' : 'color:wheel';
  const kept = page.locator('[data-panel][data-floating]').filter({ has: page.locator(`[data-part-kind="${kind}"]`) });
  await expect(kept).toHaveCount(1);
  return kept;
}

const header = (panel: Locator) => panel.locator('[data-panel-bar]');

async function box(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function middle(locator: Locator) {
  const { x, y, width, height } = await box(locator);
  return { x: x + width / 2, y: y + height / 2 };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, by = false) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(by ? from.x + to.x : to.x, by ? from.y + to.y : to.y, { steps: 6 });
  await page.mouse.up();
}

async function stroke(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await drag(page, from, to);
  await page.evaluate(() => window.__paintDebug!.waitSettled());
}
