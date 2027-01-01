import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/** Two groups over an empty drawing, the colours and the layers, and a toolbar. */
const part = (id: string, kind: string, column: number, row: number, columns = 1, rows = 1) => ({ id, kind, cell: { column, row }, span: { columns, rows } });
const group = (id: string, x: number, y: number, parts: ReturnType<typeof part>[]) => ({ id, at: { x, y }, floating: true, parts });
const groups = [
  group('colours', 0.4, 0.05, [part('pair', 'color:pair', 0, 0, 2), part('hex', 'color:hex', 2, 0, 5), part('wheel', 'color:wheel', 0, 1, 7, 7)]),
  group('layers', 0.15, 0.4, [part('blend', 'layers:blend', 0, 0, 5), part('adjust', 'layers:adjust', 5, 0), part('strip', 'layers:strip', 0, 1, 6, 8)]),
  group('toolbar', 0.02, 0.1, ['select', 'lasso', 'eraser'].map((tool, row) => part(`bar-${tool}`, `action:${tool}`, 0, row)))
];
const view = { width: 1280, height: 900 };

for (const hand of ['mouse', 'finger'] as const) {
  test(`two groups make a column of an empty wall, by the ${hand}, which is resized as one and taken apart again`, async ({ paint }) => {
    const { page } = paint;
    await open(paint, groups);
    const drag = hand === 'mouse' ? byMouse(page) : await byFinger(page);
    const [colours, layers] = [page.locator('[data-panel="colours"]'), page.locator('[data-panel="layers"]')];
    const free = [await box(colours), await box(layers)] as const;
    const mark = page.locator('[data-dock-mark="area"]');

    // The panel is held by its middle, so the pointer is far from the wall when the panel comes up to it.
    const reach = view.width - free[0].width / 2;
    await drag(await grip(colours), { x: reach - 40, y: 200 }, async () => {
      await expect(mark).toHaveCount(0);
    });
    await expect(page.locator('[data-docked][data-panel]')).toHaveCount(0);
    await drag(await grip(colours), { x: reach - 4, y: 200 }, async () => {
      await expect(mark).toHaveCount(1);
      const { y, height } = await box(mark);
      expect([y, height]).toEqual([6, view.height - 12]);
    });
    await expectColumn(page, ['colours']);

    // Anywhere under what the first shows the second comes under it.
    await drag(await grip(layers), { x: view.width - 100, y: 700 }, async () => {
      await expect(page.locator('[data-dock-mark="line"]')).toHaveCount(1);
    });
    await expectColumn(page, ['colours', 'layers']);
    await expect(page.locator('[data-panel][data-docked] [data-panel-bar]')).toHaveCount(0);
    expect((await box(page.locator('[data-part="wheel"]'))).height).toBeCloseTo((await box(page.locator('[data-part="wheel"]'))).width);

    // The parts lie right under the grip, and the list reaches down to the edge.
    expect((await box(page.locator('[data-part="blend"]'))).y).toBeCloseTo((await box(layers)).y + 16);
    expect(bottom(await box(page.locator('[data-part="strip"]')))).toBeCloseTo(view.height - 6);

    // Both by the common edge, and between them by the seam.
    const { width } = await box(colours);
    const edge = await middle(page.locator('[data-wall-edge^="right:edge:"]'));
    await drag({ x: edge.x, y: 800 }, { x: edge.x - 72, y: 800 });
    for (const panel of [colours, layers]) {
      await expect.poll(async () => (await box(panel)).width).toBeCloseTo(width + 72);
    }

    const { height } = await box(colours);
    const from = await middle(page.locator('[data-wall-edge^="right:seam:"]'));
    await drag(from, { x: from.x, y: from.y + 36 });
    await expect.poll(async () => (await box(colours)).height).toBeCloseTo(height + 36);
    await expectColumn(page, ['colours', 'layers']);

    const kept = [await box(colours), await box(layers)];
    await page.reload();
    await paint.waitSettled();
    expect([await box(colours), await box(layers)]).toEqual(kept);

    // Out again as large as they were; the last one takes the column along.
    await drag(await grip(colours), { x: 500, y: 100 });
    await expectColumn(page, ['layers']);
    expect(await size(colours)).toEqual([free[0].width, free[0].height]);
    await drag(await grip(layers), { x: 300, y: 450 });
    await expect(page.locator('[data-panel][data-docked], [data-section]')).toHaveCount(0);
    expect(await size(layers)).toEqual([free[1].width, free[1].height]);
    expect(await strokes(page)).toBe(0);
  });
}

for (const hand of ['mouse', 'finger'] as const) {
  test(`the edge of a column and the seams in it follow the ${hand} by the pixel, what stretches with them, and the buttons keep their size`, async ({ paint }) => {
    const { page } = paint;
    await openColumn(paint);
    const part = (id: string) => page.locator(`[data-part="${id}"]`);
    const [colours, layers] = [page.locator('[data-panel="ps-color-panel"]'), page.locator('[data-panel="ps-layers-panel"]')];
    const buttons = async () => Promise.all(['ps-colors', 'ps-clear', 'ps-adjust'].map(async (id) => size(part(id))));
    const [kept, list] = [await buttons(), await box(part('ps-layers'))];
    // Nothing is left empty between the wheel and the grip under it.
    expect(bottom(await box(part('ps-picker')))).toBeCloseTo(bottom(await box(colours)));
    const drag = hand === 'mouse' ? byMouse(page) : await byFinger(page);

    const edge = await middle(page.locator('[data-wall-edge^="right:edge:"]'));
    for (const x of [-31, -50]) {
      const before = await box(part('ps-layers'));
      const from = { x: (await middle(page.locator('[data-wall-edge^="right:edge:"]'))).x, y: 800 };
      await drag(from, { x: from.x + x, y: 800 }, async () => {
        await expect.poll(async () => (await box(part('ps-layers'))).width).toBeCloseTo(before.width - x);
        const picker = await box(part('ps-picker'));
        expect([picker.width, picker.height]).toEqual([expect.closeTo(before.width - x), expect.closeTo(before.width - x)]);
        expect((await middle(page.locator('[data-wall-edge^="right:edge:"]'))).x).toBeCloseTo(from.x + x);
        expect(await buttons()).toEqual(kept);
      });
    }

    expect((await middle(page.locator('[data-wall-edge^="right:edge:"]'))).x).toBeCloseTo(edge.x - 81);
    const from = await middle(page.locator('[data-wall-edge^="right:seam:"]'));
    const [wheel, lower] = [await box(part('ps-picker')), await box(layers)];
    await drag(from, { x: from.x, y: from.y - 53 }, async () => {
      await expect.poll(async () => (await box(layers)).y).toBeCloseTo(lower.y - 53);
      expect((await box(part('ps-picker'))).height).toBeCloseTo(wheel.height - 53);
      expect(bottom(await box(part('ps-layers')))).toBeCloseTo(bottom(list));
    });

    // The canvas of the wheel was scaled along the way, and has the pixels of its size now.
    await expect.poll(() => part('ps-picker').locator('canvas').evaluate((canvas: HTMLCanvasElement) => Math.abs(canvas.width - canvas.getBoundingClientRect().width * devicePixelRatio))).toBeLessThan(1.5);
    const shown = await Promise.all(['ps-picker', 'ps-layers', 'ps-hex', 'ps-adjust'].map((id) => box(part(id))));
    await page.reload();
    await paint.waitSettled();
    expect(await Promise.all(['ps-picker', 'ps-layers', 'ps-hex', 'ps-adjust'].map((id) => box(part(id))))).toEqual(shown);
    expect(await strokes(page)).toBe(0);
  });
}

test('on a high screen the wheel is as large as a wide column, and the seam under it goes up', async ({ paint }) => {
  const { page } = paint;
  await openColumn(paint);
  await page.setViewportSize({ width: 2400, height: 2100 });
  const [picker, disc] = [page.locator('[data-part="ps-picker"]'), page.locator('[data-part="ps-picker"] [aria-label="Color disc"]')];
  await expect.poll(async () => bottom(await box(page.locator('[data-part="ps-layers"]')))).toBeCloseTo(2100 - 6);
  const edge = await middle(page.locator('[data-wall-edge^="right:edge:"]'));
  await byMouse(page)(edge, { x: edge.x - 420, y: edge.y });
  const wide = await box(picker);
  expect(wide.width).toBeGreaterThan(600);
  // The disc lies on a mat, which takes a tenth of the picker.
  await expect.poll(async () => (await box(disc)).width).toBeGreaterThan(wide.width * 0.9);

  const seam = await middle(page.locator('[data-wall-edge^="right:seam:"]'));
  await byMouse(page)(seam, { x: seam.x, y: seam.y - 250 });
  await expect.poll(async () => (await box(picker)).height).toBeCloseTo(wide.height - 250);
  await expect.poll(async () => (await box(disc)).width).toBeGreaterThan((wide.height - 250) * 0.9);
  expect((await box(disc)).width).toBeLessThan(wide.height - 250);
});

test('a floating panel is stretched by the pixel too, and is so after a reload', async ({ paint }) => {
  const { page } = paint;
  await open(paint, groups);
  const colours = page.locator('[data-panel="colours"]');
  const before = await box(colours);
  const corner = { x: before.x + before.width - 2, y: before.y + before.height - 2 };
  await byMouse(page)(corner, { x: corner.x + 47, y: corner.y + 29 });
  await expect.poll(() => size(colours)).toEqual([expect.closeTo(before.width + 47), expect.closeTo(before.height + 29)]);
  expect((await box(page.locator('[data-part="wheel"]'))).width).toBeCloseTo(before.width + 47 - 12);
  await page.reload();
  await paint.waitSettled();
  expect(await size(colours)).toEqual([expect.closeTo(before.width + 47), expect.closeTo(before.height + 29)]);
});

test('a toolbar sticks to the wall as before, and the layout editor makes columns too', async ({ paint }) => {
  const { page } = paint;
  await open(paint, groups);
  const drag = byMouse(page);
  const bar = page.locator('[data-panel="toolbar"]');
  await drag(await grip(bar), { x: view.width - 24, y: 500 }, async () => {
    await expect(page.locator('[data-dock-mark]')).toHaveCount(0);
  });
  await expect.poll(async () => (await box(bar)).x + (await box(bar)).width).toBeCloseTo(view.width);
  await expect(page.locator('[data-section]')).toHaveCount(0);

  await page.evaluate(() => window.__paintDebug!.dispatch('studio.editLayout', undefined));
  await drag(await grip(page.locator('[data-panel="colours"]')), { x: view.width - 100, y: 200 });
  await expectColumn(page, ['colours']);
});

test('the Photoshop-like layout has its colours and layers as two groups, which a new screen keeps in order', async ({ paint }) => {
  const { page } = paint;
  await openColumn(paint);
  await expectColumn(page, ['ps-color-panel', 'ps-layers-panel']);

  for (const size of [{ width: 900, height: 1280 }, { width: 1280, height: 560 }, view]) {
    await page.setViewportSize(size);
    await expectColumn(page, ['ps-color-panel', 'ps-layers-panel']);
  }
});

/** The Photoshop-like layout, whose column at the right wall is of two groups. */
async function openColumn(paint: PaintPage) {
  await paint.page.setViewportSize(view);
  await paint.goto();
  await paint.page.evaluate(() => localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'photoshop' })));
  await paint.page.reload();
  await paint.waitSettled();
}

async function open(paint: PaintPage, panels: unknown[]) {
  await paint.page.setViewportSize(view);
  await paint.goto();
  await paint.page.evaluate((panels) => {
    localStorage.setItem('paint:workspace.board', JSON.stringify({ version: 6, board: { panels } }));
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'custom' }));
  }, panels);
  await paint.page.reload();
  await paint.waitSettled();
  await expect(paint.page.locator('[data-panel="colours"]')).toBeVisible();
}

/** Waits until the groups `ids` stand one under another at the right wall, over all of it. */
async function expectColumn(page: Page, ids: string[]) {
  const { width, height } = page.viewportSize()!;
  await expect
    .poll(async () => {
      const found = await page.locator('[data-panel][data-docked]').evaluateAll((panels) =>
        panels.map((panel) => ({ id: (panel as HTMLElement).dataset.panel!, box: panel.getBoundingClientRect() })).sort((a, b) => a.box.top - b.box.top)
      );
      let edge = 2;
      const joined = found.every(({ box }) => {
        const flush = Math.abs(box.top - edge - 4) < 0.5 && Math.abs(box.right - width + 6) < 0.5;
        edge = box.bottom;
        return flush;
      });
      return { ids: found.map(({ id }) => id), joined, rest: Math.round(height - edge) };
    })
    .toEqual({ ids, joined: true, rest: 6 });
}

const strokes = (page: Page) =>
  page.evaluate(() => window.__paintDebug!.getTrace().commands.filter(({ type }) => type === 'begin').length);

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Drag = (from: Point, to: Point, held?: () => Promise<void>) => Promise<void>;

const bottom = ({ y, height }: Box) => y + height;
const grip = (panel: Locator) => middle(panel.locator('[data-floating-grip]'));

async function box(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function size(locator: Locator) {
  const { width, height } = await box(locator);
  return [width, height];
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
