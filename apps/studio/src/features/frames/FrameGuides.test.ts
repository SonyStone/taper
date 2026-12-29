import { expect, it } from 'vitest';
import { frameMarks } from './FrameGuides';
import type { Frame } from './createFrames';

const frame = (id: string, left: number, top: number, width: number, height: number) => ({ id, name: id, left, top, width, height }) as Frame;

it('dims other frames only where the active one does not cover them', () => {
  const dimmed = (activeId: string | undefined) => {
    const frames = [frame('page', 0, 0, 100, 100), frame('panel', 20, 30, 40, 50), frame('beside', 200, 0, 10, 10)];
    return frameMarks(frames, activeId).flatMap((mark) => {
      if (mark.kind !== 'area') {
        return [];
      }

      const [left, top, , , right, bottom] = mark.points as [number, number, number, number, number, number];
      return [[left, top, right, bottom]];
    });
  };
  expect(dimmed('panel')).toEqual([[0, 0, 100, 30], [0, 80, 100, 100], [0, 30, 20, 80], [60, 30, 100, 80], [200, 0, 210, 10]]);
  // The panel lies wholly under the page.
  expect(dimmed('page')).toEqual([[200, 0, 210, 10]]);
  expect(dimmed(undefined)).toEqual([]);
});
