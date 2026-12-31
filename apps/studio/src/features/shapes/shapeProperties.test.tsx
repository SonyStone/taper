// @vitest-environment jsdom
import { isPaint, nothingLost, shapeExamples, tried } from '@taperpaint/core/testing/shapeProperties';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { render, type JSX } from '@solidjs/web';
import { flush } from 'solid-js';
import { expect, it } from 'vitest';
import { combineShapes } from './combineShapes';
import { styledShape } from './createShapes';
import { canOutline, outlined } from './outlineShapes';
import { withAxes } from './shapeAxes';
import { ShapeOverlay } from './ShapeOverlay';
import { ShapeSwatch } from './ShapeSwatch';

// Whatever changes how a shape looks on the canvas goes on to what is made of it, or that says that it cannot.

it('shows it in the list of shapes, but for the widths of lines', async () => {
  const { lost, ...refusals } = await tried((shape) => shown(() => <ShapeSwatch shape={shape} size={24} />));
  expect(lost.filter((change) => !change.startsWith('geometry.path.subpaths.widths.'))).toEqual([]);
  expect(refusals).toEqual({ refuses: [], says: [] });
});

it('shows it while the shape is drawn', async () => {
  expect(await tried((shape) => shown(() => (
    <ShapeOverlay shape={undefined} box={undefined} members={[]} guides={[]} drawing={shape} toScreen={(point) => point} toDocument={(point) => point} scale={1} onDrag={() => undefined} draw={() => {}} />
  )))).toEqual(nothingLost);
});

it('keeps it in letters that become paths, and in lines that become areas', async () => {
  expect(await tried((shape) => (canOutline(shape, 'letters') ? outlined(shape, 'letters') : undefined))).toEqual({
    ...nothingLost, refuses: Object.keys(shapeExamples).filter((name) => !texts.includes(name))
  });
  expect(await tried((shape) => (canOutline(shape, 'line') ? outlined(shape, 'line') : undefined))).toEqual({
    lost: [], refuses: ['text', 'text on a line'],
    says: [
      'Give this shape its full opacity first: the parts of its line would show through each other.',
      'Give this shape sharp edges first: the parts of its line would show through each other.',
      'Make paths of these letters first: their line would show through them.'
    ]
  });
});

it('keeps the paint of shapes that are combined, cut and given another style or box', async () => {
  const beside: VectorShape = { id: 'beside', matrix: [1, 0, 0, 1, 40, 60], geometry: { kind: 'rect', width: 30, height: 30 }, fill: '#000000' };
  expect(await tried((shape) => combineShapes([shape, beside], 'subtract'), isPaint)).toEqual(nothingLost);
  expect(await tried((shape) => styledShape(shape, {}))).toEqual(nothingLost);
  expect(await tried((shape) => withAxes(shape, 0.5))).toEqual(nothingLost);
});

const texts = ['text', 'lined text', 'hollow text', 'text on a line'];

/** The markup of `content`, without names that differ from one time to the next. */
function shown(content: () => JSX.Element): string {
  const box = document.createElement('div');
  const dispose = render(content, box);
  flush();
  const markup = box.innerHTML.replace(/\bcl-[\w-]+|(?<=id="|url\(#)[^")]+/g, '');
  dispose();
  return markup;
}
