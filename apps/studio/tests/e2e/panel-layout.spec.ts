import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/** The board of these tests: the Photoshop-like one, with its tools, as a toolbar, and the layers of a folder floating over the drawing. */
const tools = ['select', 'transform', 'lasso', 'eraser', 'fill', 'gradient', 'symmetry', 'text', 'shape'];
const floating = [
  {
    id: 'toolbar',
    at: { x: 0.3, y: 0.3 },
    floating: true,
    parts: tools.map((tool, row) => ({ id: `bar-${tool}`, kind: `action:${tool}`, cell: { column: 0, row }, span: { columns: 1, rows: 1 } }))
  },
  {
    id: 'colours',
    at: { x: 0.5, y: 0.5 },
    floating: true,
    title: 'Colours',
    parts: [{ id: 'own-wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 5, rows: 5 } }]
  }
];

test('the edge of the right column resizes it, by the mouse and by a finger, and Escape gives the size back', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const layers = page.locator('[data-part="ps-layers"]');
  const button = page.locator('[data-part="ps-adjust"]');
  const before = { layers: await box(layers), button: await box(button), tools: await box(page.locator('[data-part="ps-brush"]')) };
  const edge = page.locator('[data-wall-edge="right:edge:ps-colors"]');

  await drag(page, await middle(edge), { x: -115, y: 30 });
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(before.layers.width + 115);
  expect((await box(layers)).x).toBeCloseTo(before.layers.x - 115);
  expect(await box(button)).toEqual(before.button);
  expect(await box(page.locator('[data-part="ps-brush"]'))).toEqual(before.tools);
  await page.reload();
  await paint.waitSettled();
  expect((await box(layers)).width).toBeCloseTo(before.layers.width + 115);

  // Given up half way, by the key or by the browser.
  const at = await middle(edge);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 80, at.y, { steps: 4 });
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(before.layers.width + 35);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(before.layers.width + 115);
  const touch = await fingers(page);
  await touch('touchStart', at.x - 12, at.y);
  await touch('touchMove', at.x + 60, at.y);
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(before.layers.width + 43);
  await touch('touchCancel');
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(before.layers.width + 115);

  // A finger takes the edge from beside it, and draws nothing.
  await touch('touchStart', at.x - 12, at.y);
  await touch('touchMove', at.x + 30, at.y);
  await touch('touchMove', at.x + 60, at.y);
  await touch('touchEnd');
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(before.layers.width + 43);
  expect(await strokes(page)).toBe(0);

  // A second finger means a pinch: the size comes back, and the edge stays there.
  const width = (await box(layers)).width;
  const pinch = await page.context().newCDPSession(page);
  const both = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { id: number; x: number; y: number }[]) =>
    pinch.send('Input.dispatchTouchEvent', { type, touchPoints });
  const thumb = { id: 1, ...(await middle(edge)) };
  await both('touchStart', [thumb]);
  await both('touchMove', [{ ...thumb, x: thumb.x - 80 }]);
  await expect.poll(async () => (await box(layers)).width).toBeGreaterThan(width);
  await both('touchStart', [{ ...thumb, x: thumb.x - 80 }, { id: 2, x: 500, y: thumb.y }]);
  await expect.poll(async () => (await box(layers)).width).toBeCloseTo(width);
  await both('touchMove', [{ ...thumb, x: thumb.x - 160 }, { id: 2, x: 420, y: thumb.y }]);
  await both('touchEnd', []);
  expect((await box(layers)).width).toBeCloseTo(width);

  // The pen or the mouse draws from the same place.
  const beside = await middle(edge);
  await drag(page, { x: beside.x - 12, y: beside.y }, { x: -200, y: 40 });
  await expect.poll(() => strokes(page)).toBeGreaterThan(0);
  expect((await box(layers)).width).toBeCloseTo(before.layers.width + 43);
});

test('a dragged toolbar looks as it does at rest, and comes to lie beside the panels, not over them', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const bar = page.locator('[data-panel="toolbar"]');
  const colours = page.locator('[data-panel="colours"]');
  const rest = await looks(bar);
  const from = await middle(bar.locator('[data-floating-grip]'));

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 90, { steps: 5 });
  await expect(page.locator('[data-drag-ghost], [data-landing-slot], [data-resting-place]')).toHaveCount(0);
  await expect.poll(async () => (await middle(bar.locator('[data-floating-grip]'))).y).toBeCloseTo(from.y + 90);
  expect(await looks(bar)).toEqual(rest);

  // Over the fields of the column, which take no panel, it shows where it will lie.
  const layers = await box(page.locator('[data-part="ps-layers"]'));
  const blend = await middle(page.locator('[data-part="ps-blend"]'));
  await page.mouse.move(blend.x, blend.y, { steps: 5 });
  const mark = page.locator('[data-resting-place]');
  await expect(mark).toHaveCount(1);
  const place = await box(mark);
  await page.mouse.up();
  await expect(mark).toHaveCount(0);
  await expect.poll(async () => close(await box(bar), place)).toBe(true);
  expect(place.x + place.width).toBeCloseTo(layers.x - 6);

  // And beside another floating panel.
  const target = await box(colours);
  await drag(page, await middle(bar.locator('[data-floating-grip]')), { x: target.x + 40, y: target.y + 60 }, false);
  await expect.poll(async () => (await box(bar)).x).not.toBeCloseTo(place.x);
  expect(meet(await box(bar), await box(colours))).toBe(false);
});

test('a panel left at another goes along as that is resized, until it is dragged away', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const bar = page.locator('[data-panel="toolbar"]');
  const colours = page.locator('[data-panel="colours"]');
  const column = async () => (await box(page.locator('[data-part="ps-layers"]'))).x - 6;
  const right = async (panel: Locator) => (await box(panel)).x + (await box(panel)).width;
  const grip = await middle(bar.locator('[data-floating-grip]'));
  const start = await box(bar);

  // Near the column the toolbar snaps to it, and the colours to the toolbar.
  await drag(page, grip, { x: (await column()) - start.x - start.width - 7, y: 0 });
  await expect.poll(() => right(bar)).toBeCloseTo(await column());
  // It grows together with the column: the plate of the board is under it, beside the one of the colours.
  const plates = page.locator('[data-plate-contour]');
  await expect(plates).toHaveCount(2);
  await expect(bar.locator('[data-plate-contour]')).toHaveCount(0);
  const wheel = await box(colours);
  await drag(page, await middle(colours.locator('[data-panel-bar]')), { x: (await box(bar)).x - wheel.x - wheel.width - 7, y: 0 });
  await expect.poll(() => right(colours)).toBeCloseTo((await box(bar)).x);
  await expect(plates).toHaveCount(1);

  const edge = page.locator('[data-wall-edge="right:edge:ps-colors"]');
  const before = await column();
  const at = await middle(edge);
  await page.mouse.move(at.x, 850);
  await page.mouse.down();
  await page.mouse.move(at.x - 72, 850, { steps: 4 });
  // Already while the column is dragged.
  await expect.poll(column).toBeCloseTo(before - 72);
  await expect.poll(() => right(bar)).toBeCloseTo(before - 72);
  await page.mouse.up();
  await expect.poll(() => right(colours)).toBeCloseTo((await box(bar)).x);

  await page.reload();
  await paint.waitSettled();
  expect(await right(bar)).toBeCloseTo(before - 72);
  await page.setViewportSize({ width: 1000, height: 1200 });
  await expect.poll(column).toBeCloseTo(1000 - (1280 - before) - 72);
  expect(await right(bar)).toBeCloseTo(await column());

  await drag(page, await middle(bar.locator('[data-floating-grip]')), { x: -300, y: 40 });
  // Both have left the column, as one.
  await expect(plates).toHaveCount(2);
  const away = await box(bar);
  await drag(page, { ...(await middle(edge)), y: 1150 }, { x: 72, y: 0 });
  await expect.poll(column).toBeCloseTo(1000 - (1280 - before));
  expect(await box(bar)).toEqual(away);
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
  await expect(paint.page.locator('[data-panel="toolbar"]')).toBeVisible();
}

/** What a panel is drawn with: the plate, and the frame, ground and fade of every button. */
async function looks(panel: Locator) {
  return panel.evaluate((element) =>
    [element, ...element.querySelectorAll('[data-part], [data-part] button, path')].map((one) => {
      const { opacity, filter, fill, backgroundColor, boxShadow, outlineStyle, borderStyle, visibility } = getComputedStyle(one);
      return { opacity, filter, fill, backgroundColor, boxShadow, outlineStyle, borderStyle, visibility };
    })
  );
}

const strokes = (page: Page) =>
  page.evaluate(() => window.__paintDebug!.getTrace().commands.filter(({ type }) => type === 'begin').length);

async function fingers(page: Page) {
  const client = await page.context().newCDPSession(page);
  return (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', x?: number, y?: number) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y! }] });
}

type Box = { x: number; y: number; width: number; height: number };
const meet = (a: Box, b: Box) =>
  a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
const close = (a: Box, b: Box) => (['x', 'y', 'width', 'height'] as const).every((key) => Math.abs(a[key] - b[key]) < 1);

async function box(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function middle(locator: Locator) {
  const { x, y, width, height } = await box(locator);
  return { x: x + width / 2, y: y + height / 2 };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, by = true) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(by ? from.x + to.x : to.x, by ? from.y + to.y : to.y, { steps: 6 });
  await page.mouse.up();
}
