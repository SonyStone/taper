import type { Point } from '@taperpaint/core/camera';

/** What they are drawn with, around it white. */
const ink = '#20292f';

/**
 * The pointers that the canvas and the handles on it show, as values of the CSS `cursor` property. They are drawn here, so
 * that everyone has the same ones on light and dark drawings, and name one of the system's for where a browser takes no
 * picture: Chrome leaves out one that would reach over the edge of the page. Buttons, fields and text keep the system's
 * own, which people set up for themselves.
 */
export const cursors = {
  arrow: picture({ hot: [4, 3], instead: 'default', body: `<path d="M4 3 19.5 11.7 12.4 13.9 9 20.8Z" fill="${ink}" stroke="#fff" stroke-width="1.7"/>` }),
  busy: 'progress',
  cross: picture({ hot: [13, 13], instead: 'crosshair', body: lines('M13 3v6.5M13 16.5V23M3 13h6.5M16.5 13H23M13 13h.01') }),
  grab: picture({ hot: [13, 13], instead: 'grab', body: hand('M9 13V6.5a1.8 1.8 0 0 1 3.6 0V11.5V4.8a1.8 1.8 0 0 1 3.6 0V11.5V6.5a1.8 1.8 0 0 1 3.6 0V13V9.5a1.7 1.7 0 0 1 3.4 0V16c0 4.2-2.7 7.2-6.9 7.2h-1.2c-2.5 0-4.2-1-5.5-3l-4.2-6.1a1.9 1.9 0 0 1 3-2.3Z') }),
  grabbing: picture({ hot: [13, 13], instead: 'grabbing', body: hand('M9 13V10.5a1.8 1.8 0 0 1 3.6 0V9.8a1.8 1.8 0 0 1 3.6 0V10.5a1.8 1.8 0 0 1 3.6 0V11.5a1.7 1.7 0 0 1 3.4 0V16c0 4.2-2.7 7.2-6.9 7.2h-1.2c-2.5 0-4.2-1-5.3-3l-2.4-4.1a1.9 1.9 0 0 1 1.6-3.1Z') }),
  move: picture({ hot: [13, 13], instead: 'move', body: lines('M13 4v18M4 13h18M10 7l3-3 3 3M10 19l3 3 3-3M7 10l-3 3 3 3M19 10l3 3-3 3') }),
  pen: picture({ hot: [3, 3], instead: 'crosshair', body: `${lines('M18.5 14.5 14.5 18.5')}<path d="M3 3 14.5 6.8 17.3 13.4 13.4 17.3 6.8 14.5Z" fill="${ink}" stroke="#fff" stroke-width="1.5"/><path d="m4 4 6 6" stroke="#fff"/><circle cx="10.7" cy="10.7" r="1.5" fill="#fff"/>` })
} as const satisfies Record<string, string>;

export type CursorName = keyof typeof cursors;

/** The pointer of a handle that stretches along `angle`, in degrees clockwise from the right of the screen. */
export function resizeCursor(angle: number): string {
  const step = turned(angle, 180);
  return (resizes[step] ??= picture({
    hot: [13, 13], instead: systemResizes[Math.round(step / 45) % 4]!, turn: step, body: lines('M4 13h18M8 9l-4 4 4 4M18 9l4 4-4 4')
  }));
}

/** The pointer of a handle that turns what it stands out from at `angle`, as {@link resizeCursor} has it. */
export function rotateCursor(angle: number): string {
  const step = turned(angle, 360);
  return (rotates[step] ??= picture({
    hot: [13, 13], instead: 'grab', turn: step, body: lines('M9.5 4.5a10.5 10.5 0 0 1 0 17M10.5 8.6l-1-4.1 4.2-.3M10.5 17.4l-1 4.1 4.2.3')
  }));
}

/**
 * Which way a handle of a box stretches it on the screen, in degrees: away from the middle, for a corner halfway between
 * the two sides that meet there. `place` takes a place in the box, from -1 to 1 both ways, to the screen.
 */
export function handleAngle(handle: Point, place: (at: Point) => Point): number {
  const middle = place({ x: 0, y: 0 });
  const away = (at: Point) => {
    const { x, y } = place(at);
    const length = Math.hypot(x - middle.x, y - middle.y);
    return length ? { x: (x - middle.x) / length, y: (y - middle.y) / length } : { x: 0, y: 0 };
  };
  const [across, down] = [away({ x: handle.x, y: 0 }), away({ x: 0, y: handle.y })];
  return (Math.atan2(across.y + down.y, across.x + down.x) * 180) / Math.PI;
}

/**
 * Has a handle show `cursor` once a pointer comes over it, which is when it is asked for: handles move with the view, and
 * those that no pointer is near have nothing to do for theirs.
 */
export function pointed(cursor: () => string) {
  return ({ currentTarget }: PointerEvent & { currentTarget: SVGElement }) => {
    currentTarget.style.cursor = cursor();
  };
}

const resizes: Record<number, string> = {};
const rotates: Record<number, string> = {};
const systemResizes = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const;

/** `angle` within a `round`, to a few degrees, so that there are only so many pictures. */
function turned(angle: number, round: number) {
  return (((Math.round(angle / 5) * 5) % round) + round) % round;
}

function lines(d: string) {
  return `<path d="${d}" stroke="#fff" stroke-width="4.6"/><path d="${d}" stroke="${ink}" stroke-width="1.9"/>`;
}

function hand(d: string) {
  return `<path d="${d}" stroke="#fff" stroke-width="4"/><path d="${d}" fill="#fff" stroke="${ink}" stroke-width="1.6"/>`;
}

function picture({ hot, instead, body, turn = 0 }: { hot: readonly [number, number]; /** The system's. */ instead: string; body: string; turn?: number }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" fill="none" stroke-linecap="round" stroke-linejoin="round"><g transform="rotate(${turn} 13 13)">${body}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hot.join(' ')}, ${instead}`;
}
