// Covers: select-tool, layers, transform, shapes, brush
import { expect, test, type PaintPage } from './support/fixtures';

const low = { x: 520, y: 320 };
const high = { x: 760, y: 320 };

test('a new editor begins with the tool that selects, which takes and moves the layer under the pointer', async ({ paint }) => {
  const { page } = paint;
  await paint.goto('worker', { brush: false });
  const select = page.locator('[data-part-kind="action:select"] button');
  await expect(select).toHaveAttribute('aria-pressed', 'true');

  await twoLayers(paint);
  const [bottom, top] = (await state(paint)).layers.map(({ id }) => id);
  await page.keyboard.press('v');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  const before = await state(paint);
  expect(before.activeId).toBe(top);
  const [ink, paper] = [await colorAt(paint, low), await colorAt(paint, { x: low.x, y: low.y + 200 })];
  expect(ink).not.toEqual(paper);

  // A press that stays where it is selects, and changes nothing that could be undone.
  await page.mouse.click(low.x, low.y);
  await expect.poll(async () => (await state(paint)).activeId).toBe(bottom);
  await page.mouse.click(low.x, low.y);
  await undo(paint);
  expect([await colorAt(paint, low), await colorAt(paint, high)]).toEqual([ink, paper]);
  await dispatch(paint, 'history.redo');
  expect(await colorAt(paint, high)).toEqual(ink);

  await dispatch(paint, 'layer.select', { id: top });
  await drag(paint, low, { x: low.x, y: low.y + 200 });
  await expect.poll(() => colorAt(paint, { x: low.x, y: low.y + 200 })).toEqual(ink);
  expect(await colorAt(paint, low)).toEqual(paper);
  expect(await colorAt(paint, high)).toEqual(ink);
  await undo(paint);
  expect([await colorAt(paint, low), await colorAt(paint, high)]).toEqual([ink, ink]);

  // One press takes another layer and moves it. Beside all paint there is nothing to move.
  await drag(paint, high, { x: high.x, y: high.y + 200 });
  await expect.poll(async () => (await state(paint)).activeId).toBe(top);
  await expect.poll(() => colorAt(paint, { x: high.x, y: high.y + 200 })).toEqual(ink);
  await drag(paint, { x: 640, y: 560 }, { x: 700, y: 600 });
  await undo(paint);
  expect([await colorAt(paint, low), await colorAt(paint, high)]).toEqual([ink, ink]);
  await expect(page.getByLabel('Transform box')).toHaveCount(0);
});

test('it leaves hidden layers alone, moves one with locked empty pixels, and takes a shape where that is on top', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await twoLayers(paint);
  const [bottom, top] = (await state(paint)).layers.map(({ id }) => id);
  await dispatch(paint, 'layer.select', { id: bottom });
  await drag(paint, { x: high.x - 40, y: high.y }, { x: high.x + 40, y: high.y });
  await page.keyboard.press('v');
  const taken = async () => {
    await dispatch(paint, 'layer.select', { id: bottom });
    await page.mouse.click(high.x, high.y);
    await paint.waitSettled();
    return (await state(paint)).activeId;
  };
  expect(await taken()).toBe(top);
  await dispatch(paint, 'layer.setVisibility', { id: top, visible: false });
  expect(await taken()).toBe(bottom);
  await dispatch(paint, 'layer.setVisibility', { id: top, visible: true });
  await dispatch(paint, 'layer.action', { type: 'update', id: top, patch: { alphaLock: true } });
  expect(await taken()).toBe(top);
  const free = { x: high.x, y: high.y + 200 };
  const paper = await colorAt(paint, free);
  await drag(paint, high, free);
  await expect.poll(() => colorAt(paint, free)).not.toEqual(paper);
  await undo(paint);
  await dispatch(paint, 'layer.action', { type: 'update', id: top, patch: { alphaLock: false } });

  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true });
  await dispatch(paint, 'tool.choose', { tool: 'shape' });
  await drag(paint, { x: high.x - 60, y: high.y - 60 }, { x: high.x + 60, y: high.y + 60 });
  await paint.waitSettled();
  const shapes = (await state(paint)).activeId;
  await page.keyboard.press('v');
  await drag(paint, high, { x: high.x, y: high.y + 200 });
  await paint.waitSettled();
  const { activeId, layers } = await state(paint);
  expect(activeId).toBe(shapes);
  expect(layers.find(({ id }) => id === shapes)!.shapes![0]!.matrix.slice(4)).toEqual([expect.any(Number), expect.any(Number)]);
  await expect(page.locator('[data-handle]')).toHaveCount(8);
  expect(await taken()).toBe(top);
});

test('a stroke that begins as a moved layer is put down is kept, and both are steps of their own', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await twoLayers(paint);
  await page.keyboard.press('v');
  const [ink, free, beside] = [await colorAt(paint, low), { x: low.x, y: low.y + 200 }, { x: low.x + 120, y: low.y + 120 }];
  const paper = await colorAt(paint, free);
  await page.mouse.move(low.x, low.y);
  await page.mouse.down();
  await page.mouse.move(free.x, free.y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press('b');
  await page.mouse.move(beside.x - 30, beside.y);
  await page.mouse.down();
  await page.mouse.move(beside.x + 30, beside.y, { steps: 4 });
  await page.mouse.up();
  await paint.waitSettled();
  expect([await colorAt(paint, low), await colorAt(paint, free), await colorAt(paint, beside)]).toEqual([paper, ink, ink]);
  await undo(paint);
  expect([await colorAt(paint, low), await colorAt(paint, free), await colorAt(paint, beside)]).toEqual([paper, ink, paper]);
  await undo(paint);
  expect([await colorAt(paint, low), await colorAt(paint, free)]).toEqual([ink, paper]);
});

test('a new start has the brush back, but no tool that would fill or draw over the drawing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const afterReload = async (tool: string) => {
    await dispatch(paint, 'tool.choose', { tool });
    await paint.waitSettled();
    await page.reload();
    return (await paint.waitSettled()).tool;
  };
  expect(await afterReload('eraser')).toBe('eraser');
  expect(await afterReload('gradient')).toBe('select');
  expect(await afterReload('brush')).toBe('brush');
});

test('a box and Shift hold several layers and shapes, here and in the list, and a drag on any moves all in one step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await twoLayers(paint);
  const down = (point: typeof low, by = 160) => ({ x: point.x, y: point.y + by });
  const [ink, paper] = [await colorAt(paint, low), await colorAt(paint, down(low))];
  const shown = async (...points: (typeof low)[]) => Promise.all(points.map(async (point) => JSON.stringify(await colorAt(paint, point)) !== JSON.stringify(paper)));
  const chosen = page.locator('[data-layers-look] [data-selected]');
  const [bottom, top] = (await state(paint)).layers.map(({ id }) => id);

  // Two shapes on a layer of their own, one of them within the box.
  const [one, other] = [{ x: 640, y: 320 }, { x: 640, y: 560 }];
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true });
  await dispatch(paint, 'tool.choose', { tool: 'shape' });
  for (const { x, y } of [one, other]) {
    await drag(paint, { x: x - 20, y: y - 20 }, { x: x + 20, y: y + 20 });
  }
  const shapes = (await state(paint)).activeId;

  await page.keyboard.press('v');
  await drag(paint, { x: 440, y: 260 }, { x: 820, y: 380 });
  await expect(chosen).toHaveCount(2);
  await expect(page.locator('[data-handle]')).toHaveCount(0);
  await drag(paint, low, down(low));
  await expect.poll(() => shown(down(low), down(high), down(one), other)).toEqual([true, true, true, true]);
  expect(await shown(low, high, one)).toEqual([false, false, false]);
  await undo(paint);
  await expect.poll(() => shown(low, high, one, other)).toEqual([true, true, true, true]);
  expect(await shown(down(low), down(high), down(one))).toEqual([false, false, false]);

  // Beside all of them nothing is held any more. Shift puts one after another to what is held.
  await page.mouse.click(460, 520);
  await paint.waitSettled();
  await expect(chosen).toHaveCount(0);
  await page.mouse.click(low.x, low.y);
  await expect.poll(async () => (await state(paint)).activeId).toBe(bottom);
  await page.keyboard.down('Shift');
  await page.mouse.click(high.x, high.y);
  await page.keyboard.up('Shift');
  await expect(chosen).toHaveCount(2);
  await drag(paint, high, down(high));
  await expect.poll(() => shown(down(low), down(high), one, other)).toEqual([true, true, true, true]);
  await undo(paint);
  await expect.poll(() => shown(low, high)).toEqual([true, true]);
  await page.keyboard.down('Shift');
  await page.mouse.click(high.x, high.y);
  await page.keyboard.up('Shift');
  await expect(chosen).toHaveCount(1);

  // What the list has chosen moves as well, a whole layer of shapes among it.
  await dispatch(paint, 'layer.choose', { ids: [top, shapes] });
  await expect(chosen).toHaveCount(2);
  await drag(paint, high, down(high, -140));
  await expect.poll(() => shown(low, down(high, -140), down(one, -140), down(other, -140))).toEqual([true, true, true, true]);
  expect(await shown(high, one, other, down(low, -140))).toEqual([false, false, false, false]);
  await undo(paint);
  await expect.poll(() => shown(low, high, one, other)).toEqual([true, true, true, true]);
  expect(ink).not.toEqual(paper);
});

test('strokes of a layer that a box picks beside pixels go with them, and the others stay', async ({ paint }) => {
  await paint.goto();
  await twoLayers(paint);
  await dispatch(paint, 'layer.action', { type: 'add', patch: { strokes: true } });
  const [one, other] = [{ x: 640, y: 320 }, { x: 640, y: 540 }];
  for (const { x, y } of [one, other]) {
    await drag(paint, { x: x - 20, y }, { x: x + 20, y });
  }

  const down = ({ x, y }: typeof low) => ({ x, y: y + 120 });
  const paper = JSON.stringify(await colorAt(paint, down(low)));
  const shown = async (...points: (typeof low)[]) => Promise.all(points.map(async (point) => JSON.stringify(await colorAt(paint, point)) !== paper));
  const places = [low, one, high, other, down(low), down(one), down(high)];
  const before = [true, true, true, true, false, false, false];
  expect(await shown(...places)).toEqual(before);
  await paint.page.keyboard.press('v');
  await drag(paint, { x: 440, y: 260 }, { x: 820, y: 380 });
  // By the stroke, which takes the layers of pixels along as they take it.
  await drag(paint, one, down(one));
  await expect.poll(() => shown(...places)).toEqual([false, false, false, true, true, true, true]);
  await undo(paint);
  await expect.poll(() => shown(...places)).toEqual(before);
});

/** A stroke at `low` on a layer and one at `high` on another over it. */
async function twoLayers(paint: PaintPage) {
  await dispatch(paint, 'tool.choose', { tool: 'brush' });
  await dispatch(paint, 'brush.setSize', { size: 40 });
  await drag(paint, { x: low.x - 40, y: low.y }, { x: low.x + 40, y: low.y });
  await dispatch(paint, 'layer.add');
  await drag(paint, { x: high.x - 40, y: high.y }, { x: high.x + 40, y: high.y });
  await paint.waitSettled();
}

async function drag({ page, waitSettled }: PaintPage, from: typeof low, to: typeof low) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await waitSettled();
}

async function dispatch({ page, waitSettled }: PaintPage, id: string, params?: unknown) {
  await page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  await waitSettled();
}

async function undo(paint: PaintPage) {
  await paint.page.keyboard.press('ControlOrMeta+z');
  await paint.waitSettled();
}

function state(paint: PaintPage) {
  return paint.waitSettled();
}

/** The color shown on the canvas at a point of the page. */
async function colorAt(paint: PaintPage, point: typeof low) {
  const { PNG } = await import('pngjs');
  const shot = PNG.sync.read(await paint.page.screenshot({ clip: { ...point, width: 1, height: 1 } }));
  return [...shot.data.subarray(0, 3)];
}
