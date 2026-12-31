import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/** The Photoshop-like board with the colours and a toolbar over the drawing. */
const tools = ['select', 'transform', 'lasso', 'eraser', 'fill', 'gradient', 'symmetry', 'text', 'shape'];
const span = (columns: number, rows: number) => ({ columns, rows });
const floating = [
  {
    id: 'colours',
    at: { x: 0.45, y: 0.1 },
    floating: true,
    title: 'Colours',
    opener: 'elsewhere',
    parts: [
      { id: 'own-wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: span(5, 5) },
      { id: 'own-hue', kind: 'value:hue', cell: { column: 0, row: 5 }, span: span(5, 1) }
    ]
  },
  {
    id: 'toolbar',
    at: { x: 0.3, y: 0.3 },
    floating: true,
    parts: tools.map((tool, row) => ({ id: `bar-${tool}`, kind: `action:${tool}`, cell: { column: 0, row }, span: span(1, 1) }))
  }
];

test('a panel dropped on the layers becomes a tab there, by the mouse, and leaves the column as it was', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const layers = page.locator('[data-part="ps-layers"]');
  const colours = page.locator('[data-panel="colours"]');
  const before = await column(page);
  const free = await box(colours);

  // While it is held there, its place is marked and the panel shows only its name.
  const over = await middle(layers);
  await hold(page, await middle(header(colours)), over);
  await expect(page.locator('[data-dock-mark="area"]')).toHaveCount(1);
  await expect(page.locator('[data-dock-name]')).toHaveText('Colours');
  expect(await column(page)).toEqual(before);
  await page.mouse.up();

  const tab = (name: string) => page.locator('[data-docked]').getByRole('tab', { name });
  await expect(page.locator('[data-docked]').getByRole('tab')).toHaveText(['Layers', 'Colours']);
  await expect(tab('Colours')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-dock-mark], [data-dock-name]')).toHaveCount(0);
  await expect(page.locator('[data-part="own-hue"]')).toBeVisible();
  expect((await box(page.locator('[data-part="own-hue"]'))).width).toBeCloseTo(before['ps-layers']!.width);

  // The layers have no Close, as nothing would bring them back; the colours do.
  await expect(page.getByRole('button', { name: 'Close Colours' })).toBeVisible();
  await tab('Layers').click();
  await expect(layers.getByRole('button', { name: 'New layer' })).toBeVisible();
  await expect(page.locator('[data-docked]').getByRole('button', { name: /^Close/ })).toHaveCount(0);

  await page.reload();
  await paint.waitSettled();
  await expect(tab('Layers')).toHaveAttribute('aria-selected', 'true');

  // Along the header it changes its place; out of it, it floats as large as it was.
  await drag(page, await middle(tab('Colours')), await offset(tab('Layers'), 6));
  await expect(page.locator('[data-docked]').getByRole('tab')).toHaveText(['Colours', 'Layers']);
  await drag(page, await middle(tab('Colours')), { x: 640, y: 300 });
  await expect(page.locator('[data-docked]')).toHaveCount(0);
  await expect.poll(() => column(page)).toEqual(before);
  const out = await box(colours);
  expect([out.width, out.height]).toEqual([free.width, free.height]);
  expect(await strokes(page)).toBe(0);
});

test('a finger makes a section of a panel, which goes along with the column until it is closed', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const colours = page.locator('[data-panel="colours"]');
  const before = await column(page);
  const picker = before['ps-picker']!;
  await swipe(page, await middle(header(colours)), { x: picker.x + 90, y: picker.y + picker.height + 2 }, async () => {
    await expect(page.locator('[data-dock-mark="line"]')).toHaveCount(1);
    await expect(page.locator('[data-dock-mark="area"]')).toHaveCount(0);
  });
  await expect(page.locator('[data-panel="colours"][data-docked]')).toHaveCount(1);
  const section = async () => box(page.locator('[data-panel="colours"]'));
  expect(await section()).toMatchObject({ x: picker.x, y: picker.y + picker.height + 4, width: picker.width });
  const after = await column(page);
  expect(after['ps-picker']).toEqual(picker);
  expect(after['ps-blend']!.y).toBeCloseTo((await section()).y + (await section()).height + 4);
  const bottom = ({ y, height }: Box) => y + height;
  expect(bottom(after['ps-layers']!)).toBeCloseTo(bottom(before['ps-layers']!));

  // The toolbar goes to the end, over the edge of the screen, and is laid out again.
  const layers = after['ps-layers']!;
  await swipe(page, await middle(page.locator('[data-panel="toolbar"] [data-floating-grip]')), { x: layers.x + 90, y: 898 });
  const bar = page.locator('[data-panel="toolbar"][data-docked]');
  await expect(bar).toHaveCount(1);
  expect(bottom(await box(bar))).toBeCloseTo(894);
  expect((await box(page.locator('[data-part="bar-symmetry"]'))).x).toBeCloseTo((await box(page.locator('[data-part="bar-select"]'))).x);

  // Its parts work, and the edge of the column stretches those that can.
  await page.locator('[data-part="bar-lasso"]').getByRole('button').first().click();
  await expect(page.locator('[data-part="bar-lasso"]').getByRole('button').first()).toHaveAttribute('aria-pressed', 'true');
  const edge = await middle(page.locator('[data-wall-edge^="right:edge:"]'));
  await drag(page, edge, { x: edge.x - 72, y: edge.y });
  await expect.poll(async () => (await section()).width).toBeCloseTo(picker.width + 72);
  expect((await box(page.locator('[data-part="own-hue"]'))).width).toBeCloseTo(picker.width + 72);
  await page.reload();
  await paint.waitSettled();
  expect((await section()).width).toBeCloseTo(picker.width + 72);

  // Little room: everything stays on the screen, and comes back.
  const shown = await column(page);
  await page.setViewportSize({ width: 1280, height: 600 });
  await expect.poll(async () => bottom(await box(bar))).toBeLessThanOrEqual(600);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(() => column(page)).toEqual(shown);

  await page.getByRole('button', { name: 'Close Colours' }).click();
  await expect(colours).toHaveCount(0);
  await expect.poll(async () => (await column(page))['ps-blend']!.y).toBeCloseTo(before['ps-blend']!.y);
});

test('over buttons a panel lies beside the column as before, and Escape gives a held one back', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const colours = page.locator('[data-panel="colours"]');
  const start = await box(colours);
  const blend = await middle(page.locator('[data-part="ps-blend"]'));
  await hold(page, await middle(header(colours)), blend);
  await expect(page.locator('[data-resting-place]')).toHaveCount(1);
  await expect(page.locator('[data-dock-mark]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await box(colours)).toEqual(start);

  // The layout editor puts panels together the same way.
  await page.evaluate(() => window.__paintDebug!.dispatch('studio.editLayout', undefined));
  await drag(page, await middle(header(colours)), await middle(page.locator('[data-part="ps-layers"]')));
  await expect(page.locator('[data-docked]').getByRole('tab')).toHaveText(['Layers', 'Colours']);

  // A tile that has become a tab leaves the board there as any tile does: the whole section, held beside its tabs.
  const bar = await box(page.locator('[data-docked] [data-panel-bar]'));
  await hold(page, { x: bar.x + bar.width - 10, y: bar.y + 16 }, { x: 640, y: 400 });
  const away = await middle(page.getByRole('status').filter({ hasText: 'Drop to put away' }));
  await page.mouse.move(away.x, away.y, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator('[data-docked], [data-panel="colours"], [data-part="ps-layers"]')).toHaveCount(0);
  await expect(page.locator('[data-part="ps-blend"]')).toHaveCount(1);
});

async function open(paint: PaintPage) {
  await paint.page.setViewportSize({ width: 1280, height: 900 });
  await paint.goto();
  await paint.page.evaluate(async (panels) => {
    const { tileColumnBoard } = await import('/src/variants/lego/testBoards.ts' as string);
    localStorage.setItem('paint:workspace.board', JSON.stringify({ version: 6, board: { panels: [...tileColumnBoard.panels, ...panels] } }));
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'custom' }));
  }, floating);
  await paint.page.reload();
  await paint.waitSettled();
  await expect(paint.page.locator('[data-panel="colours"]')).toBeVisible();
}

const header = (panel: Locator) => panel.locator('[data-panel-bar]');

/** Where the tiles of the right column show. */
async function column(page: Page): Promise<Record<string, Box>> {
  return page.locator('[data-panel="ps-panels"] > [data-part]').evaluateAll((parts) =>
    Object.fromEntries(
      parts.map((part) => {
        const { x, y, width, height } = part.getBoundingClientRect();
        return [(part as HTMLElement).dataset.part!, { x, y, width, height }];
      })
    )
  );
}

const strokes = (page: Page) =>
  page.evaluate(() => window.__paintDebug!.getTrace().commands.filter(({ type }) => type === 'begin').length);

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

async function box(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function middle(locator: Locator) {
  const { x, y, width, height } = await box(locator);
  return { x: x + width / 2, y: y + height / 2 };
}

async function offset(locator: Locator, by: number) {
  const { x, y, height } = await box(locator);
  return { x: x + by, y: y + height / 2 };
}

async function hold(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
}

async function drag(page: Page, from: Point, to: Point) {
  await hold(page, from, to);
  await page.mouse.up();
}

/** Drags by a finger; `held` looks at the page before it is lifted. */
async function swipe(page: Page, from: Point, to: Point, held?: () => Promise<void>) {
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: Point) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  await touch('touchStart', from);
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await touch('touchMove', { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });
  }

  await held?.();
  await touch('touchEnd');
}
