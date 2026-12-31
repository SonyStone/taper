// Covers: line-width, shapes
import { readFile } from 'node:fs/promises';
import { expect, test, type PaintPage } from './support/fixtures';

test('a line is made wider and pointed by hand, keeps that when its points move, and is written to SVG as it shows', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'line', width: 20 });
  await page.keyboard.press('u');
  await drag(paint, [420, 300], [720, 300]);
  await page.keyboard.press('Shift+W');
  await expect(page.locator('[data-handle]')).toHaveCount(0);
  await drag(paint, [570, 305], [570, 345]);
  // Wide in the middle, as before at its end.
  expect([await inkAt(paint, 570, 260), await inkAt(paint, 570, 340), await inkAt(paint, 430, 314)]).toEqual([255, 255, 0]);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await expect(bar.getByRole('button', { name: 'Delete the width here' })).toBeVisible();

  await bar.getByRole('button', { name: 'Taper the ends' }).click();
  await paint.waitSettled();
  expect([await inkAt(paint, 570, 306), await inkAt(paint, 424, 306)]).toEqual([255, 0]);

  // The pen moves an end; the line still comes to a point there.
  await page.keyboard.press('p');
  await drag(paint, [720, 300], [720, 420]);
  expect([await inkAt(paint, 570, 360), await inkAt(paint, 716, 408)]).toEqual([255, 0]);
  await page.reload();
  await paint.waitSettled();
  expect(await inkAt(paint, 570, 360)).toBe(255);

  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const written = await readFile((await (await saving).path())!, 'utf8');
  expect(written).not.toContain('stroke=');
  expect(written.match(/<path /g)).toHaveLength(1);
});

test('the pencil makes a line as wide as the pen presses', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'pencil', width: 40, smoothing: 2 });
  await dispatch(paint, 'tool.choosePencil');
  await page.evaluate(() => {
    const canvas = document.querySelector('main canvas')!;
    const send = (type: string, x: number, pressure: number) => canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 7, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: 300, pressure, button: type === 'pointermove' ? -1 : 0, buttons: 1
    }));
    canvas.setPointerCapture = () => undefined;
    canvas.hasPointerCapture = () => true;
    canvas.releasePointerCapture = () => undefined;
    send('pointerdown', 420, 0.1);
    for (let step = 1; step <= 60; step++) {
      send('pointermove', 420 + step * 5, step < 30 ? 0.1 : 1);
    }

    send('pointerup', 720, 0);
  });
  await paint.waitSettled();
  // Thin where the pen barely touched, wide where it pressed.
  expect([await inkAt(paint, 490, 300), await inkAt(paint, 490, 312), await inkAt(paint, 660, 312)]).toEqual([255, 0, 255]);
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** How opaque the paint is at a point of the page. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
