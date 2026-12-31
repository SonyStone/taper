// Covers: shapes, two-lines
import { expect, test, type PaintPage } from './support/fixtures';

test('a shape is put on the side of another one by two lines that snap to both, in one undo step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  // A roof that leans, drawn with the pen, and a box to put on it.
  await dispatch(paint, 'shape.configure', { kind: 'pen', penFilled: true, penStroked: false });
  await page.keyboard.press('u');
  for (const [x, y] of [[460, 480], [700, 300], [700, 480], [460, 480]] as const) {
    await page.mouse.click(x, y);
  }

  await paint.waitSettled();
  await dispatch(paint, 'shape.configure', { kind: 'rect', filled: true, stroked: false, radius: 0 });
  await drag(paint, [460, 120], [560, 170]);
  const [roof, box] = await matrices(paint);
  await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Arrange shapes' }).click();
  await page.getByRole('menuitem', { name: 'Place by two lines' }).click();
  const bar = page.getByRole('toolbar', { name: 'Place by two lines' });
  await expect(bar.getByRole('status')).toHaveText('Draw a line on the shape');
  // Along its lower side, a few pixels off its corners, and then along the roof from its lower end up.
  await drag(paint, [463, 168], [557, 173]);
  await expect(bar.getByRole('status')).toHaveText('Now draw where that line goes');
  await page.mouse.move(463, 477);
  await page.mouse.down();
  await page.mouse.move(697, 304, { steps: 8 });
  await page.mouse.up();
  await paint.waitSettled();
  await expect(bar).toHaveCount(0);

  const [same, placed] = await matrices(paint);
  expect(same).toEqual(roof);
  const [a, b, , , x, y] = placed!.matrix;
  expect(Math.atan2(b!, a!)).toBeCloseTo(Math.atan2(300 - 480, 700 - 460), 3);
  // Its side is as long as that of the roof, and its lower left corner where that begins.
  expect(placed!.width).toBeCloseTo(300, 0);
  const height = placed!.height!;
  expect(height).toBeCloseTo(150, 0);
  const [cx, cy] = await toScreen(paint, x! - Math.sin(Math.atan2(b!, a!)) * height, y! + Math.cos(Math.atan2(b!, a!)) * height);
  expect(Math.hypot(cx - 460, cy - 480)).toBeLessThan(1);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect((await matrices(paint))[1]).toEqual(box);

  // Escape takes back the first line, and then ends it.
  await dispatch(paint, 'twoLines.start');
  await drag(paint, [463, 168], [557, 173]);
  await page.keyboard.press('Escape');
  await expect(bar.getByRole('status')).toHaveText('Draw a line on the shape');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
});

async function matrices({ page }: PaintPage) {
  return page.evaluate(() => {
    const { layers, activeId } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)!.shapes!.map(({ matrix, geometry }) => ({ matrix: [...matrix], ...('width' in geometry && { width: geometry.width, height: geometry.height }) }));
  });
}

/** The drawing shows as large as it is, so that the first shape tells where the canvas has it. */
async function toScreen({ page }: PaintPage, x: number, y: number): Promise<[number, number]> {
  const { camera, box } = await page.evaluate(() => {
    const { camera } = window.__paintDebug!.getState();
    const { width, height, left, top } = document.querySelector('main canvas')!.getBoundingClientRect();
    return { camera, box: { width, height, left, top } };
  });
  return [box.left + box.width / 2 + (x - camera.x) * camera.zoom, box.top + box.height / 2 + (y - camera.y) * camera.zoom];
}

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
