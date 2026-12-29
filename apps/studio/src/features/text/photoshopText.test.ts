import { toPsdText } from '@taperpaint/core/psdText';
import { shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';
import { serveFonts } from '../../shared/testing/testFonts';
import { createFonts } from '../fonts';
import { originalAt, shapeOf } from './photoshopText';
import { layoutText, type TextSource } from './textLayout';

const fonts = createRoot(() => createFonts({ fetch: serveFonts(), onError: () => undefined }));
await fonts.load({ font: 'sans' });
const names: Record<string, { font: string; weight: number }> = {
  'Inter-Regular': { font: 'sans', weight: 400 }, 'Inter-Bold': { font: 'sans', weight: 700 }, 'Lora-Regular': { font: 'serif', weight: 400 }
};
const plain: TextSource = { text: 'раз два\nтри', font: 'sans', size: 40, lineHeight: 1.3, align: 'left', width: 0 };

it.each([
  ['text at a point', {}],
  ['centered text', { align: 'center' }],
  ['text aligned to the right', { align: 'right', tracking: 0.1 }],
  ['text in a frame', { wraps: true, width: 130, align: 'center' }],
  ['text of several looks', {
    spans: [{ start: 0, end: 3, size: 70, font: 'serif', fill: '#ff0000' }, { start: 4, end: 7, weight: 700, underline: true, italic: true }]
  }]
] as [string, Partial<TextSource>][])('%s goes to Photoshop and comes back where it was', (_what, patch) => {
  const { geometry } = layoutText({ ...plain, ...patch }, fonts.typeface);
  // Turned, and twice as large.
  const shape: VectorShape = { id: 'text', geometry, matrix: [1.6, 1.2, -1.2, 1.6, 300, 200], fill: '#0000ff' };
  const { text } = toPsdText(shape)!;
  expect(text.runs.reduce((sum, { length }) => sum + length, 0)).toBe(geometry.text.length);
  const { shape: back } = shapeOf(text, (name) => names[name]!, fonts.typeface);
  const [before, after] = [shapeBounds(shape), shapeBounds(back)];
  for (const side of ['left', 'top', 'right', 'bottom'] as const) {
    expect(after[side]).toBeCloseTo(before[side], 1);
  }

  expect(back).toMatchObject({ fill: '#0000ff', geometry: { text: geometry.text, size: expect.closeTo(80, 6), align: geometry.align } });
  expect(originalAt([{ text }], { x: 300 + 1.6 * 20 - 1.2 * 20, y: 200 + 1.2 * 20 + 1.6 * 20 }, 0)).toEqual({ text });
  expect(originalAt([{ text }], { x: 200, y: 100 }, 0)).toBeUndefined();
});
