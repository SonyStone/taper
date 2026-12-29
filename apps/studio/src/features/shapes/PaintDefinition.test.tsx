// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { expect, it } from 'vitest';
import type { Paint } from '@taperpaint/core/vectorPaint';
import { PaintDefinition } from './PaintDefinition';

const stops = [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff', alpha: 0.5 }];

it('defines a gradient where the screen has it, and nothing for a color', () => {
  // The view shows the drawing twice as large and mirrored.
  const shown = (paint: Paint) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const dispose = render(() => <PaintDefinition id="a" paint={paint} toScreen={({ x, y }) => ({ x: 100 - 2 * x, y: 2 * y })} />, svg);
    flush();
    const [found] = svg.children;
    const result = found && [found.localName, found.id, found.getAttribute('gradientTransform'), [...found.children].map((stop) => stop.getAttribute('stop-opacity'))];
    dispose();
    return result;
  };
  expect(shown('#ff0000')).toBeUndefined();
  expect(shown({ kind: 'linear', matrix: [10, 0, 0, 5, 1, 2], stops })).toEqual(['linearGradient', 'a', 'matrix(-20 0 0 10 98 4)', ['1', '0.5']]);
  expect(shown({ kind: 'radial', matrix: [10, 0, 0, 5, 1, 2], stops })?.[0]).toBe('radialGradient');
});
