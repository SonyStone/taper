import { nothingLost, tried } from '@taperpaint/core/testing/shapeProperties';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { createTrimmer } from './createTrimmer';

it('keeps whatever changes how a line looks when a piece of it is cut away', async () => {
  // It cuts all examples from top to bottom. Once the piece on its left goes, and once that on its right.
  const across: VectorShape = {
    id: 'across', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 85, y: -200 }, { x: 85, y: 300 }] }] }, stroke: { color: '#000000', width: 1 }
  };
  expect(await tried(async (shape) => {
    const left = await Promise.all([{ x: 60, y: 45 }, { x: 120, y: 70 }].map(async (point) => {
      const trimmer = await createTrimmer([across, shape]);
      trimmer.touch(point, 40);
      return (trimmer.trim()?.shapes ?? []).filter(({ stroke }) => stroke?.width !== 1);
    }));
    return left.flat().length ? left : undefined;
  }, ({ path }) => /^(?:fill|stroke|opacity|soft|geometry\.path)\b/.test(path))).toEqual({ ...nothingLost, refuses: ['text', 'lined text', 'hollow text', 'text on a line'] });
});
