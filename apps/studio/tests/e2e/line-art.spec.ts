import { readFile } from 'node:fs/promises';
import { expect, test, type PaintPage } from './support/fixtures';

test('a drawing made of shapes goes along a line, bends as that does, is remembered, and is written to SVG as it shows', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  // A red bar with a blue one on its lower half, at the start of it.
  await dispatch(paint, 'shape.configure', { kind: 'rect' });
  await page.keyboard.press('u');
  for (const [color, from, to] of [['#ff0000', [420, 160], [540, 200]], ['#0000ff', [420, 180], [450, 200]]] as const) {
    await page.keyboard.press('Escape');
    await dispatch(paint, 'color.set', { color });
    await dispatch(paint, 'shape.configure', { filled: true, stroked: false, snaps: false });
    await drag(paint, [...from], [...to]);
  }

  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await drag(paint, [400, 140], [560, 215]);
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Make paths' }).click();
  await page.getByRole('menuitem', { name: 'Drawing for lines' }).click();
  await expect(page.getByRole('menuitem', { name: 'Kept as Drawing 1, in the line styles' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The next line is made of it: once, from end to end.
  await dispatch(paint, 'shape.deselect');
  await dispatch(paint, 'shape.configure', { kind: 'line', width: 40 });
  await bar.getByRole('button', { name: 'Line style' }).click();
  await page.getByRole('menuitemradio', { name: 'Drawing 1' }).click();
  await page.keyboard.press('Escape');
  await drag(paint, [420, 300], [720, 300]);
  expect([await colorAt(paint, 570, 290), await colorAt(paint, 480, 310), await colorAt(paint, 570, 310), await colorAt(paint, 570, 325)]).toEqual(['#ff0000', '#0000ff', '#ff0000', '']);

  // Again and again: three times as long as it is high, so two and a half of them make room for three or two.
  await bar.getByRole('button', { name: 'Line style' }).click();
  await page.getByRole('menuitemradio', { name: 'Again and again' }).click();
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  const blue = async () => {
    const colors = await Promise.all(Array.from({ length: 30 }, (_, index) => colorAt(paint, 425 + index * 10, 312)));
    return colors.filter((color, index) => color === '#0000ff' && colors[index - 1] !== '#0000ff').length;
  };
  expect(await blue()).toBe(3);

  // The pen bends the line, and the drawing with it.
  await page.keyboard.press('p');
  await drag(paint, [720, 300], [720, 420]);
  expect([await colorAt(paint, 700, 300), await colorAt(paint, 640, 382)]).toEqual(['', '#ff0000']);
  await page.waitForFunction(() => window.__paintDebug!.getState().saveState === 'saved');
  await page.reload();
  await paint.waitSettled();
  expect(await colorAt(paint, 640, 382)).toBe('#ff0000');

  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const written = await readFile((await (await saving).path())!, 'utf8');
  expect(written).not.toContain('stroke=');
  expect(written.match(/<path /g)).toHaveLength(2);

  // The device still has the drawing, and it can go from the list without any line losing it.
  await dispatch(paint, 'shape.removeLineArt', { name: 'Drawing 1' });
  await expect(async () => {
    const art = await page.evaluate(() => window.__paintDebug!.getState().layers.flatMap(({ shapes = [] }) => shapes).at(-1)!.stroke!.art);
    expect(art).toMatchObject({ name: 'Drawing 1', repeats: { gap: 0 } });
  }).toPass();
});

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}

async function drag(paint: PaintPage, from: number[], to: number[]) {
  const { mouse } = paint.page;
  await mouse.move(from[0]!, from[1]!);
  await mouse.down();
  await mouse.move(to[0]!, to[1]!, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

/** The color of the drawing at a point of the page, or nothing where it is clear. */
async function colorAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => (
    await window.__paintDebug!.readComposedPixels({ x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 })
  ).data, [x, y]);
  const [red, green, blue, alpha] = Buffer.from(data, 'base64');
  return alpha ? `#${[red, green, blue].map((value) => value!.toString(16).padStart(2, '0')).join('')}` : '';
}
