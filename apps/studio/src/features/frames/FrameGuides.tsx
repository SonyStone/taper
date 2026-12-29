import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import type { DocumentRect } from '@taperpaint/core/layersInView';
import { flat, markAccent, type DrawMarks } from '../canvas-marks';
import type { Frame } from './createFrames';

/**
 * Draws outlines of the frames over the canvas, with their names at their top-left corners: the active frame solid, the
 * others dashed and, while one is active, dimmed where it does not lie over them.
 */
export function FrameGuides(props: { frames: readonly Frame[]; activeId: string | undefined; draw: DrawMarks }) {
  props.draw('frames', () => frameMarks(props.frames, props.activeId));
  return undefined;
}

/** Exported for its test. */
export function frameMarks(frames: readonly Frame[], activeId: string | undefined): CanvasMark[] {
  const active = frames.find(({ id }) => id === activeId);
  return [
    ...(active
      ? frames.filter((frame) => frame !== active).flatMap((frame) => uncovered(frame, active))
        .map((rect): CanvasMark => ({ kind: 'area', points: corners(rect), color: dimmed }))
      : []),
    ...frames.flatMap((frame): CanvasMark[] => {
      const color = frame === active ? markAccent : '#6f7d86';
      return [
        frame === active
          ? { kind: 'line', points: corners(frame), closed: true, color, width: 1.5 }
          : { kind: 'line', points: corners(frame), closed: true, color, width: 1, dash: [6, 4] },
        ...(frame.name ? [{ kind: 'label', at: [frame.left, frame.top], offset: [0, -6], text: frame.name, color, bold: frame === active } as const] : [])
      ];
    })
  ];
}

/** The parts of `rect` that `over` does not cover, as rectangles beside each other. */
function uncovered(rect: DocumentRect, over: DocumentRect): DocumentRect[] {
  const [right, bottom] = [rect.left + rect.width, rect.top + rect.height];
  const inner = {
    left: Math.max(rect.left, over.left), top: Math.max(rect.top, over.top),
    right: Math.min(right, over.left + over.width), bottom: Math.min(bottom, over.top + over.height)
  };
  if (inner.left >= inner.right || inner.top >= inner.bottom) {
    return [rect];
  }

  return [
    { left: rect.left, top: rect.top, width: rect.width, height: inner.top - rect.top },
    { left: rect.left, top: inner.bottom, width: rect.width, height: bottom - inner.bottom },
    { left: rect.left, top: inner.top, width: inner.left - rect.left, height: inner.bottom - inner.top },
    { left: inner.right, top: inner.top, width: right - inner.right, height: inner.bottom - inner.top }
  ].filter(({ width, height }) => width > 0 && height > 0);
}

function corners({ left, top, width, height }: DocumentRect) {
  return flat([{ x: left, y: top }, { x: left + width, y: top }, { x: left + width, y: top + height }, { x: left, y: top + height }]);
}

/** The paper, as the renderer's `paperColor`, over a bit more than half of what is under it. */
const dimmed = '#faf8f48c';
