/** The pointers that the canvas and what lies on it show, as values of the CSS `cursor` property. */
export const cursors = {
  arrow: 'default',
  busy: 'progress',
  cross: 'crosshair',
  grab: 'grab',
  grabbing: 'grabbing',
  move: 'move',
  pen: 'crosshair'
} as const satisfies Record<string, string>;

export type CursorName = keyof typeof cursors;
