import { expect, it } from 'vitest';
import { validCanvasMarks, type CanvasMark } from './canvasMarks';

const valid = (mark: unknown) => validCanvasMarks({ part: 'check', order: 0, marks: [mark] });

it('takes every kind of mark', () => {
  const marks: CanvasMark[] = [
    { kind: 'line', points: [0, 0, 1, 1, 2, 0], closed: true, color: '#419bcf', width: 1.5, dash: [6, 4] },
    { kind: 'segments', points: [], color: '#419bcf', width: 1 },
    { kind: 'curve', points: [0, 0, 1, 1, 2, 2, 3, 3], color: '#419BCF80', width: 1 },
    { kind: 'stem', at: [0, 0], offset: [0, -32], color: '#419bcf', width: 1 },
    { kind: 'area', points: [0, 0, 1, 0, 1, 1], color: '#419bcf14' },
    { kind: 'points', points: [0, 0], shape: 'target', size: 9, within: { left: 0, top: 0, width: 10, height: 10 } },
    { kind: 'label', at: [0, 0], text: '', color: '#000000', box: '#ffffff' },
    { kind: 'picture', rect: { left: 0, top: 0, width: 4, height: 4 }, width: 1, height: 1, pixels: new Uint8Array(4) }
  ];
  expect(validCanvasMarks({ part: 'check', order: 0, marks })).toBe(true);
});

it.each([
  ['half a point', { kind: 'line', points: [0, 0, 1], color: '#000000', width: 1 }],
  ['a line of one point', { kind: 'line', points: [0, 0], color: '#000000', width: 1 }],
  ['a curve without its end', { kind: 'curve', points: [0, 0, 1, 1, 2, 2], color: '#000000', width: 1 }],
  ['a point nowhere', { kind: 'points', points: [NaN, 0], shape: 'circle', size: 9 }],
  ['a color by name', { kind: 'area', points: [0, 0, 1, 0, 1, 1], color: 'red' }],
  ['a dash of no length', { kind: 'line', points: [0, 0, 1, 1], color: '#000000', width: 1, dash: [0, 0] }],
  ['a picture short of pixels', { kind: 'picture', rect: { left: 0, top: 0, width: 4, height: 4 }, width: 2, height: 2, pixels: new Uint8Array(4) }],
  ['an unknown kind', { kind: 'star' }]
])('refuses %s', (_name, mark) => {
  expect(valid(mark)).toBe(false);
});
