import { screenToWorld, worldToScreen, type Camera, type Point } from '@taperpaint/core/camera';
import { expect, test, type PaintPage } from './support/fixtures';

test('handles are in the frame of the canvas that shows the drawing, wherever the view turns', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await page.keyboard.press('u');
  await page.mouse.move(420, 200);
  await page.mouse.down();
  await page.mouse.move(620, 340, { steps: 6 });
  await page.mouse.up();
  await paint.waitSettled();

  const { camera, size } = await page.evaluate(() => {
    const { width, height } = document.querySelector('main canvas')!.getBoundingClientRect();
    return { camera: window.__paintDebug!.getState().camera, size: { width, height } };
  });
  const corner = screenToWorld({ x: 620, y: 340 }, camera, size);
  for (const change of [{}, { angle: 0.7 }, { angle: -2.1, zoom: 1.6 }, { angle: 0.3, mirrored: true }]) {
    const next = { ...camera, ...change };
    const at = worldToScreen(corner, next, size);
    // White, which nothing else around the dark shape is.
    expect(await presentedAfter(paint, next, at), JSON.stringify(change)).toEqual([255, 255, 255]);
    const handle = (await page.locator('[data-handle="1,1"]').boundingBox())!;
    expect(handle.x + handle.width / 2).toBeCloseTo(at.x, 0);
    expect(handle.y + handle.height / 2).toBeCloseTo(at.y, 0);
  }

  // Nothing of it is in the drawing.
  const turned = worldToScreen(corner, { ...camera, angle: 0.3, mirrored: true }, size);
  const outside = await page.evaluate(async ([x, y]) =>
    (await window.__paintDebug!.readComposedPixels({ x: Math.round(x! * devicePixelRatio) - 40, y: Math.round(y! * devicePixelRatio) - 40, width: 80, height: 80 })).data,
  [turned.x, turned.y]);
  const pixels = Buffer.from(outside, 'base64');
  const colors = new Set(Array.from({ length: pixels.length / 4 }, (_, index) => pixels.subarray(index * 4, index * 4 + 4))
    .filter((pixel) => pixel[3] === 255).map((pixel) => pixel.join()));
  expect(colors.size).toBe(1);
});

/** The color of a point of the canvas in a frame that shows `camera`, before the page has drawn one of its own. */
async function presentedAfter({ page }: PaintPage, camera: Camera, { x, y }: Point) {
  const data = await page.evaluate(async ({ camera, x, y }) => {
    await window.__paintDebug!.dispatch('camera.navigate', camera);
    const rect = { x: Math.round(x * devicePixelRatio), y: Math.round(y * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readPresentedPixels(rect)).data;
  }, { camera, x, y });
  return [...Buffer.from(data, 'base64')].slice(0, 3);
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
