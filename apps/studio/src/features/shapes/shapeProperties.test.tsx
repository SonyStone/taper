// @vitest-environment jsdom
import { isPaint, lostBy } from '@taperpaint/core/testing/shapeProperties';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { expect, it } from 'vitest';
import { combineShapes } from './combineShapes';
import { styledShape } from './createShapes';
import { canOutline, outlined } from './outlineShapes';
import { withAxes } from './shapeAxes';
import { ShapeSwatch } from './ShapeSwatch';

// Whatever changes how a shape looks on the canvas goes on to what is made of it, or that says that it cannot.

it('shows it in the list of shapes, but for the widths of lines', async () => {
  const lost = await lostBy((shape) => {
    const box = document.createElement('div');
    const dispose = render(() => <ShapeSwatch shape={shape} size={24} />, box);
    flush();
    const shown = box.innerHTML.replace(/\bcl-[\w-]+|(?<=id="|url\(#)[^")]+/g, '');
    dispose();
    return shown;
  });
  expect(lost.filter((change) => !change.startsWith('geometry.path.subpaths.widths.'))).toEqual([]);
});

it('keeps it in letters that become paths, and in lines that become areas', async () => {
  expect(await lostBy((shape) => (canOutline(shape, 'letters') ? outlined(shape, 'letters') : undefined))).toEqual([]);
  expect(await lostBy((shape) => (canOutline(shape, 'line') ? outlined(shape, 'line') : undefined))).toEqual([]);
});

it('keeps the paint of shapes that are combined, cut and given another style or box', async () => {
  const beside: VectorShape = { id: 'beside', matrix: [1, 0, 0, 1, 40, 60], geometry: { kind: 'rect', width: 30, height: 30 }, fill: '#000000' };
  expect(await lostBy((shape) => combineShapes([shape, beside], 'subtract'), isPaint)).toEqual([]);
  expect(await lostBy((shape) => styledShape(shape, {}))).toEqual([]);
  expect(await lostBy((shape) => withAxes(shape, 0.5))).toEqual([]);
});
