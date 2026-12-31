// Covers: pointers, canvas
import type { Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

const at = { x: 620, y: 420 };
const beside = { x: 620, y: 620 };

test('the drawing always shows a pointer, whatever the tool and whatever goes on', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const { dispatch } = await stroke(paint);

  await expectPointer(page, 'system ring');
  for (const tool of ['lasso', 'fill', 'gradient', 'shape', 'text', 'local-undo', 'eraser', 'brush']) {
    await dispatch('tool.choose', { tool });
    await page.mouse.move(beside.x, beside.y);
    await expectPointer(page, tool === 'brush' || tool === 'eraser' || tool === 'local-undo' ? 'system ring' : 'system');
  }

  // Beside the box of a transform the brush does not paint, so its ring is no pointer there.
  await dispatch('transform.toggle');
  await expect(page.getByLabel('Transform box')).toBeVisible();
  await page.mouse.move(beside.x + 4, beside.y);
  await expectPointer(page, 'system');
  await dispatch('transform.cancel');
  await page.mouse.move(beside.x, beside.y);
  await expectPointer(page, 'system ring');

  await page.keyboard.down('Alt');
  await page.mouse.move(beside.x + 4, beside.y);
  await expect(page.getByLabel(/^Picking/)).toBeVisible();
  await expectPointer(page, 'system');
  await page.keyboard.up('Alt');
  await expectPointer(page, 'system ring');

  await dispatch('layer.setVisibility', { visible: false });
  await page.mouse.move(beside.x, beside.y);
  await expectPointer(page, 'system ring');
  await dispatch('layer.setVisibility', { visible: true });
});

test('the ring of a mouse is the pointer of the system, and the page draws what that cannot be', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const { dispatch } = await stroke(paint);
  const ring = page.locator('[data-brush-ring]');
  const size = (value: number) => dispatch('brush.setSize', { size: value });

  await dispatch('camera.resetZoom');
  await size(40);
  await expectPointer(page, 'system ring');
  expect(await cursorOf(page)).toContain('width%3D%2242%22');
  // It has the size of the brush in the view, from the wheel itself on.
  await dispatch('camera.zoomBy', { factor: 2 });
  expect(await cursorOf(page)).toContain('width%3D%2282%22');
  // Nothing on the page moves with the mouse then.
  await page.mouse.move(at.x + 30, at.y + 30, { steps: 5 });
  await expectPointer(page, 'system ring');

  await size(300);
  await expectPointer(page, 'both');
  await page.mouse.move(at.x + 50, at.y + 20);
  await expect.poll(() => ring.boundingBox()).toMatchObject({ x: at.x + 50 - 300, y: at.y + 20 - 300, width: 600, height: 600 });

  // At the edge of the page a browser takes no picture that reaches over it.
  await size(40);
  await page.mouse.move(at.x, 20);
  await expectPointer(page, 'page ring');
  await page.mouse.move(at.x, at.y);
  await expectPointer(page, 'system ring');

  // A pen has the ring of the page while it hovers, and none while it draws.
  const pen = (type: string, x: number, buttons: number) => page.getByLabel(/^Drawing canvas/).evaluate((canvas, [type, x, y, buttons]) =>
    void canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 7, pointerType: 'pen', clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons, pressure: buttons ? 0.5 : 0, bubbles: true, cancelable: true
    })), [type, x, at.y, buttons] as const);
  await pen('pointermove', at.x, 0);
  await expectPointer(page, 'page ring');
  await pen('pointerdown', at.x, 1);
  await pen('pointermove', at.x + 20, 1);
  await expect(ring).toHaveCount(0);
  await pen('pointerup', at.x + 20, 0);
  await expectPointer(page, 'page ring');
  await paint.waitSettled();
});

test('a hand moves the view, and the pointer of the tool is back after it', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const { dispatch } = await stroke(paint);
  await dispatch('tool.choose', { tool: 'lasso' });
  const own = await cursorOf(page);

  await page.keyboard.down('Space');
  await expect.poll(() => cursorOf(page)).toContain('grab');
  await page.mouse.down();
  await expect.poll(() => cursorOf(page)).toContain('grabbing');
  await page.mouse.move(at.x + 40, at.y);
  await page.mouse.up();
  // The key let go in another window never reaches the page.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(() => cursorOf(page)).toBe(own);
  await page.keyboard.up('Space');

  await page.mouse.down({ button: 'middle' });
  await expect.poll(() => cursorOf(page)).toContain('grabbing');
  await page.mouse.up({ button: 'middle' });
  await expect.poll(() => cursorOf(page)).toBe(own);
});

test('handles point the way they stretch, as the box and the view are turned', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const { dispatch } = await stroke(paint);
  await dispatch('transform.toggle');
  const handles = page.getByLabel('Scale handle');
  /** The system's pointer that stands in for the one over the first handle, the upper left corner. */
  const overCorner = async () => {
    await page.mouse.move(beside.x, beside.y);
    const box = (await handles.first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    return handles.first().evaluate((handle) => getComputedStyle(handle).cursor.split(', ').at(-1));
  };

  expect(await overCorner()).toBe('nwse-resize');
  await dispatch('camera.toggleMirror');
  expect(await overCorner()).toBe('nesw-resize');
  await dispatch('camera.toggleMirror');
  await dispatch('transform.editPreview', { action: 'rotate' });
  expect(await overCorner()).toBe('nesw-resize');

  // The pointer over the handle that turns the box goes around with it, wherever the mouse is.
  const turn = page.getByLabel('Rotate handle');
  const box = (await turn.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = await turn.evaluate((handle) => getComputedStyle(handle).cursor);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y + 300, { steps: 8 });
  expect(await turn.evaluate((handle) => getComputedStyle(handle).cursor)).not.toBe(before);
  await page.mouse.up();
  await dispatch('transform.cancel');
});

/** Draws a stroke through `at` and leaves the mouse there. The way to it tells the editor the zoom of the page. */
async function stroke({ page, waitSettled }: PaintPage) {
  const dispatch = async (id: string, params?: unknown) => {
    await page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
    await waitSettled();
  };
  await page.mouse.move(at.x - 200, at.y);
  await page.mouse.move(at.x - 60, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y, { steps: 6 });
  await page.mouse.up();
  await waitSettled();
  return { dispatch };
}

/**
 * Whether the pointer over the canvas is one of the system, the brush's ring as one of the system, the ring the page draws in
 * place of any other, or both a large ring of the page and a pointer of the system in it.
 */
async function expectPointer(page: Page, shown: 'system' | 'system ring' | 'page ring' | 'both') {
  await expect(page.locator('[data-brush-ring]')).toHaveCount(shown === 'page ring' || shown === 'both' ? 1 : 0);
  await expect.poll(async () => {
    const cursor = await cursorOf(page);
    return cursor === 'none' ? 'hidden' : cursor.includes('%3Ccircle') ? 'ring' : 'other';
  }).toBe({ system: 'other', 'system ring': 'ring', 'page ring': 'hidden', both: 'other' }[shown]);
}

function cursorOf(page: Page) {
  return page.getByLabel(/^Drawing canvas/).evaluate((canvas) => getComputedStyle(canvas).cursor);
}
