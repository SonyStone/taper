import { Show } from 'solid-js';

/**
 * Small, consistent line icons for the sketchbook controls. A few icons also have solid shapes (`solids`), drawn
 * filled in the same ink under their lines, where an outline alone would not read at 20 px.
 */
export function SketchIcon(props: { name: SketchIconName; size?: number }) {
  const solid = () => (solids as Partial<Record<SketchIconName, string>>)[props.name];

  return (
    <svg
      width={props.size ?? 20}
      height={props.size ?? 20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <Show when={solid()}>{(shape) => <path d={shape()} fill="currentColor" stroke="none" />}</Show>
      <path d={paths[props.name]} />
    </svg>
  );
}

/** Names of the available icons. */
export type SketchIconName = keyof typeof paths;

/** A board of checks, transparency as editors show it, in the icons' top left corner. */
const checks = 'M2 2h3.5v3.5H2ZM9 2h3.5v3.5H9ZM5.5 5.5H9V9H5.5ZM2 9h3.5v3.5H2ZM9 9h3.5v3.5H9Z';

const paths = {
  star: 'm12 3 2.7 5.9 6.3.7-4.7 4.3 1.3 6.3L12 17l-5.6 3.2 1.3-6.3L3 9.6l6.3-.7Z',
  pin: 'm9 3 9 9-3 1-3 4-2-2-6 6 6-6-2-2 4-3Z',
  lasso: 'M7 17C2 15 2 9 6 5c4-3 13-2 15 3s-2 9-8 10M8 15c-4 0-5 4-2 5s6-2 4-4c-1-1-2-1-2-1Zm-2 5c-1 2-3 2-4 1',
  zen: 'M20.5 9.5A9 9 0 1 1 15 3.6M12 12h.01',
  fullscreen: 'M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5',
  fullscreenExit: 'M3 8h5V3M16 3v5h5M21 16h-5v5M8 21v-5H3',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  zoom: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6M7 10h6M10 7v6',
  rotate: 'M20 9a8 8 0 0 0-14-3L3 9m0-6v6h6M4 15a8 8 0 0 0 14 3l3-3m0 6v-6h-6',
  tools: 'M4 4h5v5H4ZM15 4h5v5h-5ZM4 15h5v5H4ZM15 15h5v5h-5Z',
  paper: 'M4 3h16v18H4ZM8 8h8M8 12h5',
  quickshape: 'M3 17 9 5l6 12ZM15 6h6v6h-6ZM4 21h16',
  shapes: 'M3 10h11v11H3ZM9 7a6 6 0 1 1 8 8',
  shapeRect: 'M3 6h18v12H3Z',
  shapeEllipse: 'M12 6c5 0 9 2.7 9 6s-4 6-9 6-9-2.7-9-6 4-6 9-6Z',
  shapeLine: 'M5 19 19 5',
  several: 'M3 3h11v11H3ZM17 10v11M11.5 15.5h11',
  shapesUnite: 'M3 3h12v6h6v12H9v-6H3Z',
  shapesSubtract: 'M3 3h12v6H9v6H3ZM19 9h2v2M21 15v2M21 19v2h-2M15 21h-2M9 21v-2',
  shapesIntersect: 'M9 9h6v6H9ZM3 5V3h2M9 3h2M15 3v2M3 9v2M3 15h2M19 9h2v2M21 15v2M21 19v2h-2M15 21h-2M9 21v-2',
  shapesExclude: 'M3 3h12v12H3ZM9 9h12v12H9Z',
  snap: 'M5 3v9a7 7 0 0 0 14 0V3h-4v9a3 3 0 0 1-6 0V3ZM5 7h4M15 7h4',
  areas: 'M9 5.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15 5.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z',
  gap: 'M2 12h6M16 12h6M8 9v6M16 9v6',
  arrange: 'M3 6h9M3 12h9M3 18h9M18 4v16M15 7l3-3 3 3M15 17l3 3 3-3',
  orderFront: 'M12 14V4M8 8l4-4 4 4M4 18h16M4 21h16',
  orderForward: 'M12 16V6M8 10l4-4 4 4M4 20h16',
  orderBackward: 'M12 8v10M8 14l4 4 4-4M4 4h16',
  orderBack: 'M12 10v10M8 16l4 4 4-4M4 3h16M4 6h16',
  /* A snail. */
  lagged: 'M3 19h15c2 0 3-1.5 3-3.5V9M21 9l-2-3M21 9l1.5-3M15 13a5 5 0 1 0-5 5M10 13a2 2 0 1 0 2 2',
  /* A slanted line, an arrow from it, and the same line level. */
  twoLines: 'M3 11 11 3M4 21h16M13 8c3 0 5 2 5 6M15.5 12l2.5 2.5L20.5 12',
  boxTurned: 'M9 2 22 11 15 22 2 13ZM8.5 12.5c1-4 5-5 7-1',
  shapesLeft: 'M3 3v18M7 5h13v5H7ZM7 14h7v5H7Z',
  shapesCenter: 'M12 2v3M12 10v4M12 19v3M5 5h14v5H5ZM8 14h8v5H8Z',
  shapesRight: 'M21 3v18M4 5h13v5H4ZM10 14h7v5h-7Z',
  shapesTop: 'M3 3h18M5 7h5v13H5ZM14 7h5v7h-5Z',
  shapesMiddle: 'M2 12h3M10 12h4M19 12h3M5 5h5v14H5ZM14 8h5v8h-5Z',
  shapesBottom: 'M3 21h18M5 4h5v13H5ZM14 10h5v7h-5Z',
  gapsAcross: 'M3 3v18M21 3v18M9 7h6v10H9Z',
  gapsDown: 'M3 3h18M3 21h18M7 9h10v6H7Z',
  parallel: 'M9 9h6v6H9ZM8 3h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z',
  trace: 'M3 3h11v5M3 3v11h5M6 11l3-4 3 3M13 13h6v6h-6ZM11.5 11.5h3v3h-3ZM17.5 17.5h3v3h-3Z',
  lineAround: 'M7 12h10M7 6.5h10a5.5 5.5 0 0 1 0 11H7a5.5 5.5 0 0 1 0-11Z',
  lineSolid: 'M3 12h18',
  lineDashed: 'M2 12h4.5M9.75 12h4.5M17.5 12H22',
  lineDotted: 'M3 11.5h1v1H3ZM8.7 11.5h1v1h-1ZM14.3 11.5h1v1h-1ZM20 11.5h1v1h-1Z',
  endRound: 'M21 7H9a5 5 0 0 0 0 10h12M9 12h12',
  endFlat: 'M21 7H9v10h12M9 12h12',
  endSquare: 'M21 7H4v10h17M9 12h12M9 10.5v3',
  outlines: 'M4 15C4 8 9 4 16 4M9 20c0-7 4-11 11-11M4 15l5 5M16 4l4 5M2.5 13.5h3v3h-3ZM7.5 18.5h3v3h-3Z',
  smoothing: 'M2 15c2-8 4-8 5-3s3 5 5-1 5-7 10-4',
  widthLine: 'M2 12c4-1 6-6 10-6s6 5 10 6c-4 1-6 6-10 6S6 13 2 12ZM12 3v18',
  widthTaper: 'M2 12c5-1 6-5 10-5s5 4 10 5c-5 1-6 5-10 5S7 13 2 12Z',
  reshape: 'M2 17c6 0 5-9 10-9s4 9 10 9M12 21v-8M9 16l3-3 3 3',
  twirl: 'M12 12c0-1.5 2.5-1.5 2.5.5 0 2.5-5.5 2.5-5.5-1 0-4.5 9-4.5 9 1 0 6.5-12 6.5-12-1.5C6 4 16 2 20 6',
  pinch: 'M2 12h6M5.5 9.5 8 12l-2.5 2.5M22 12h-6M18.5 9.5 16 12l2.5 2.5M4 4c5 3 11 3 16 0M4 20c5-3 11-3 16 0',
  lineThicker: 'M2 12c5 0 5-5 10-5s5 5 10 5c-5 0-5 5-10 5s-5-5-10-5ZM12 1v3M10.5 2.5h3M12 20v3',
  lineThinner: 'M2 7c5 0 5 4 10 4s5-4 10-4M2 17c5 0 5-4 10-4s5 4 10 4',
  reach: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 12h9M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
  widthEven: 'M2 8h20M2 16h20',
  widthSide: 'M2 16h20M2 16c5 0 6-9 10-9s5 9 10 9',
  penCurve: 'M4 19C4 9 9 5 17 5M2 17h4v4H2ZM17 3h4v4h-4ZM8 5h6M6 5a1 1 0 1 0-2 0 1 1 0 0 0 2 0',
  nodeSharp: 'M4 20 10.5 8M13.5 8 20 20M9.5 4h5v5h-5Z',
  nodeCorner: 'M4 20c0-6 2-11 5.5-12.5M14.5 7.5C18 9 20 14 20 20M9.5 4h5v5h-5Z',
  nodeSmooth: 'M3 19C3 10 6 6.5 9.5 6.5M14.5 6.5C18 6.5 21 10 21 19M14.5 6.5a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0',
  nodeSlide: 'M3 17C6 9 18 9 21 17M12 13.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M7 4 4 6.5 7 9M17 4l3 2.5L17 9',
  /* An arc, the ends of the teeth on it, and the teeth. */
  comb: 'M7 19a5 5 0 0 1 10 0M2 19a10 10 0 0 1 20 0M12 14V9M8.5 15.5l-3.6-3.6M15.5 15.5l3.6-3.6',
  /* A line from one point to another, with one between them crossed out. */
  nodesClean: 'M6 17.5C8 12 16 12 18 17.5M6 19.5a2 2 0 1 0-4 0 2 2 0 0 0 4 0M22 19.5a2 2 0 1 0-4 0 2 2 0 0 0 4 0M9 3.5l6 6M15 3.5l-6 6',
  /* A disc whose edge fades out in rings of dots. */
  softEdge: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3.5v.6M12 19.9v.6M3.5 12h.6M19.9 12h.6M6 6l.4.4M17.6 17.6l.4.4M6 18l.4-.4M17.6 6.4l.4-.4',
  corner: 'M4 20v-6A10 10 0 0 1 14 4h6',
  cornerInverted: 'M4 20v-6A10 10 0 0 0 14 4h6',
  cornerCut: 'M4 20v-6L14 4h6',
  text: 'M5 8V5h14v3M12 5v14M9 19h6',
  /* A T over an arc, over a line with an arrow up to it, and on a straight line with the arc gone. */
  textOnLine: 'M7 7V4h10v3M12 4v9M10 13h4M2 21c5-6 15-6 20 0',
  textLift: 'M4 20h16M12 16V4M8 8l4-4 4 4',
  textStraight: 'M7 7V4h10v3M12 4v11M9.5 15h5M3 20h18',
  alignLeft: 'M4 6h16M4 10h10M4 14h16M4 18h10',
  alignCenter: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  alignRight: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  letterSpacing: 'M7 14 10 5l3 9M8 11h4M3 5v14M21 5v14M6.5 18.5 4.5 17l2-1.5M17.5 18.5l2-1.5-2-1.5M5 17h14',
  lineSpacing: 'M11 6h9M11 12h9M11 18h9M5 5v14M2.5 7.5 5 5l2.5 2.5M2.5 16.5 5 19l2.5-2.5',
  pressure: 'M4 3v17h17M4 20C15 20 9 4 21 4',
  symmetry:
    'M12 3v18M12 9C9 2 2 2 3 9c0 3 4 4 9 3C5 11 3 16 5 20c3 2 5-2 7-6M12 9c3-7 10-7 9 0 0 3-4 4-9 3 7-1 9 4 7 8-3 2-5-2-7-6',
  mirror: 'M12 2v20M3 5v14l6-7-6-7Zm18 0v14l-6-7 6-7Z',
  draw: 'm15 4 5 5M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15l-1 6 5-2',
  fill: 'm9 3 10 10-7 7a2 2 0 0 1-3 0l-6-6a2 2 0 0 1 0-3l7-7M5 13h14M20 17s-2 2-2 3a2 2 0 0 0 4 0c0-1-2-3-2-3',
  erase: 'm14 3 7 7a1 1 0 0 1 0 2l-9 9H7l-5-5a1 1 0 0 1 0-2L12 3a1 1 0 0 1 2 0ZM7 9l8 8M12 21h10',
  select: 'm5 3 14 9-7 2-3 7Z',
  edit: 'M6 6h12v12H6ZM3 3h6v6H3ZM15 15h6v6h-6Z',
  pan: 'M8 12V5a2 2 0 0 1 4 0v7-9a2 2 0 0 1 4 0v9-7a2 2 0 0 1 4 0v10c0 4-3 7-7 7h-1c-2 0-4-1-5-3l-4-6a2 2 0 0 1 3-2l2 2',
  orbit: 'M21 12a9 9 0 1 1-3-7M21 3v6h-6M12 7a5 5 0 0 1 0 10 5 5 0 0 1 0-10Z',
  folder: 'M3 5h7l2 3h9v12H3Z',
  mergeDown: 'M5 3h14v5H5ZM12 9v7m-3-3 3 3 3-3M4 20h16',
  layers: 'm12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5',
  adjust: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 3v18',
  shade: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM19 8 8 19M20 12l-8 8M16 5 5 16',
  mask: 'M4 5h16v14H4ZM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
  layerPick: 'm11 2 9 4.5-9 4.5-9-4.5ZM2 11.5l7 3.5M2 16l6 3M13 12l8 4-3.4 1.4L16 21Z',
  strokes: 'M3 17C6 7 10 7 11 12s5 5 9-6M2 15.5h3v3H2ZM18.5 4.5h3v3h-3Z',
  brush: 'm14 3 7 7-9 9-7-7ZM6 13c-4 0-4 5-4 8 3 0 8 0 8-4M12 5l7 7',
  scene: 'm12 2 9 5v10l-9 5-9-5V7Zm0 10v10M3 7l9 5 9-5M12 2v10',
  gallery: 'M4 4h7v7H4ZM13 4h7v7h-7ZM4 13h7v7H4ZM13 13h7v7h-7Z',
  animation: 'M3 5h18v14H3ZM7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4',
  undo: 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6',
  localUndo: 'M10 7 6 11l4 4M6 11h7a4 4 0 0 1 0 8h-2M3 4h2M8 4h2M13 4h2M18 4h2M21 7v2M21 12v2',
  redo: 'm15 5 6 6-6 6m6-6H10a6 6 0 0 0-6 6',
  gradient: 'M4 4h16v16H4ZM8 4v16M12 4v16M15.5 4v16M18.5 4v16',
  gradientHandles: 'M8.2 15.8l7.6-7.6M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  gradientLine: 'M3 17c5-12 13 2 18-10M3 21h.01M8 21h.01M13 21h.01M18 21h.01',
  gradientRadial: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10ZM12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
  swap: 'M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4',
  numbers: 'M10 4 8 20M16 4l-2 16M5 9h15M4 15h15',
  distort: 'M7 5l11-1 2 15-16 1ZM7 5a1 1 0 1 0 0 .1M18 4a1 1 0 1 0 0 .1M20 19a1 1 0 1 0 0 .1M4 20a1 1 0 1 0 0 .1',
  warp: 'M4 5c5 3 11-3 16 0M4 12c5 3 11-3 16 0M4 19c5 3 11-3 16 0M4 5v14M12 6v14M20 5v14',
  perspective: 'M8 5h8l5 14H3ZM12 5v14M5.5 12h13',
  /* Lines that meet on a horizon. */
  vanishing: 'M2 9h20M12 9 3 20M12 9l9 11M12 9v11M12 9 2 13.5M12 9l10 4.5',
  magnet: 'M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4ZM5 8h4M15 8h4',
  selectRect: 'M4 6h3M10 6h4M17 6h3v3M20 12v3M20 18v0h-3M14 18h-4M7 18H4v-3M4 12V9',
  selectEllipse: 'M12 5c4.5 0 8 3 8 7M20 12c0 4-3.5 7-8 7M12 19c-4.5 0-8-3-8-7M4 12c0-4 3.5-7 8-7',
  selectPolygon: 'M5 19 8 5l9 4 2 10ZM5 19h.01M8 5h.01M17 9h.01M19 19h.01',
  magicWand: 'M4 20 15 9l-2-2L2 18ZM17 3v4M15 5h4M20 9v3M18.5 10.5h3M11 2v2M10 3h2',
  selectNew: 'M5 5h14v14H5Z',
  selectAdd: 'M4 4h10v6h6v10H10v-6H4Z',
  selectSubtract: 'M4 4h10v6h-4v4H4ZM13 13h7v7h-7Z',
  selectIntersect: 'M4 4h10v10H4ZM10 10h10v10H10ZM10 13l3-3M10 14h4v-4',
  selectInvert: 'M3 3h18v18H3ZM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM3 9l6-6M15 21l6-6M3 15 6 12M18 12l3-3',
  feather: 'M20 4c-8 0-14 6-14 14v2M6 18 16 8M9 14h6M12 10h5',
  selectAll: 'M4 4h3M10 4h4M17 4h3v3M20 10v4M20 17v3h-3M14 20h-4M7 20H4v-3M4 14v-4M4 7V4M8 8h8v8H8Z',
  fillSelection: 'M5 5h14v14H5ZM5 9l4-4M5 14l9-9M5 19 19 5M10 19l9-9M15 19l4-4',
  picker: 'm14 7 3 3M5 19l1-4 9-9 3 3-9 9-4 1Zm9-15 2-1 5 5-1 2-3 1-4-4 1-3Z',
  close: 'm6 6 12 12M6 18 18 6',
  more: 'M5 11v2M12 11v2M19 11v2',
  home: 'm3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  left: 'm15 5-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  hidden: 'm3 3 18 18M9 5c7-2 13 7 13 7l-3 4M15 19C8 21 2 12 2 12l3-4',
  lock: 'M6 10h12v11H6Zm2 0V6a4 4 0 0 1 8 0v4M12 14v3',
  /* An arrow hooked down onto the layer below it. */
  clip: 'M4 4h8a3 3 0 0 1 3 3v6m-3-3 3 3 3-3M3 17h18v4H3Z',
  check: 'm5 12 5 5 9-11',
  cut: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8.5 7.5 20 19M8.5 16.5 20 5',
  paste: 'M9 3h6v3H9ZM7 4.5H5V21h14V4.5h-2M9 12h6M9 16h4',
  newLayer: 'm12 3 10 5-10 5L2 8Zm-10 9 10 5 4-2M19 15v6M16 18h6',
  dropLayer: 'm12 3 10 5-10 5L2 8Zm-10 9 10 5 4-2M16 18h6',
  flipVertical: 'M2 12h20M5 3v6l7-6H5Zm0 18v-6l7 6H5Zm14-18v6l-7-6h7Zm0 18v-6l-7 6h7Z',
  proportions: 'M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6M14 4h6v6M10 20H4v-6',
  pixels: 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z',
  reset: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4',
  unlock: 'M6 10h12v11H6Zm2 0V6a4 4 0 0 1 8 0M12 14v3',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  copy: 'M8 8h12v12H8ZM4 16V4h12',
  share: 'M12 15V3M8 7l4-4 4 4M7 11H4v10h16V11h-3',
  /* A picture of a hill under the sun. */
  picture: 'M3 5h18v14H3ZM3 16l5-5 4 4 3-3 6 6M16 9h.01',
  save: 'M12 3v12M8 11l4 4 4-4M4 16v5h16v-5',
  grip: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01',
  up: 'm6 14 6-6 6 6',
  down: 'm6 10 6 6 6-6',
  book: 'M4 3h15v18H4ZM8 3v18M2 7h4M2 12h4M2 17h4M12 7h4',
  menu: 'M4 6.5h16M4 12h16M4 17.5h16',
  options:
    'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1',
  sliders: 'M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4',
  sizes:
    'M4 18.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M8 13.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M13 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  bars: 'M4 15h3v5H4ZM10.5 10h3v10h-3ZM17 4h3v16h-3Z',
  scatter:
    'M4.7 6a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M11.7 5a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M17.7 8a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M7.7 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M14.7 13a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M3.7 18a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M10.7 19a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M17.7 18a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0',
  texture: 'M4 4h16v16H4ZM4 9c3-2 5 2 8 0s5 2 8 0M4 15c3-2 5 2 8 0s5 2 8 0',
  dualTip: 'M4 12a5 5 0 1 0 10 0a5 5 0 1 0-10 0M10 12a5 5 0 1 0 10 0a5 5 0 1 0-10 0',
  hue: 'M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 12V4M12 12l6.9 4M12 12l-6.9 4',
  tilt: 'M4 20h16M8 20l8-16M14 20a6 6 0 0 0-3.3-5.4',
  bristles: 'M9 21h6l-1-6h-4ZM10 15 6 4M11 15 10 3M13 15l1-12M14 15l4-11',
  pencil: 'M8 21V9l4-6 4 6v12M8 9h8M11 4.5h2',
  /* The kinds of brushes that work on the paint that is there: a finger, a flat wet brush, an edge and a drop. */
  smudge: 'M10 13V4.6a1.6 1.6 0 0 1 3.2 0v6l4.4 1a2 2 0 0 1 1.5 2.3L18.2 18H9.8l-4.3-4.6c-1-1.2.6-2.8 1.9-1.9ZM10 21.5h8.2',
  mixer: 'M6 3h12v10H6ZM6 9.5h12M10 3v3M14 3v3M10.2 13v6.2a1.8 1.8 0 0 0 3.6 0V13',
  sharpen: 'M12 4.5 20.5 19.5h-17Z',
  blur: 'M12 3.5c4 4.6 6 7.8 6 10.7a6 6 0 0 1-12 0c0-2.9 2-6.1 6-10.7Z',
  /* Transparency (the checks of `solids`) under a padlock, shut or open: lock transparent pixels, not the layer. */
  alphaLock: 'M12 15h10v7H12ZM14 15v-2.5a3 3 0 0 1 6 0V15',
  alphaUnlock: 'M12 15h10v7H12ZM14 15v-4a3 3 0 0 1 6 0',
  /* An artist's palette with dabs of paint: mixing colors, not picking one. */
  mixing:
    'M12 3a9 9 0 0 0 0 18c1.4 0 2-.8 2-1.8 0-1.4-1.2-1.6-1.2-2.8 0-1 .8-1.6 2-1.6H17a4 4 0 0 0 4-4c0-4.4-4-7.8-9-7.8ZM6.6 11.5a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0M9.8 7a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0M14.8 7.6a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0',
  /* A text field holding a T, a caret standing out of it: a name to type. */
  rename: 'M13 7H3v10h10M19 7h2v10h-2M6 10h5M8.5 10v4.5M16 4.5v15M14.5 4.5h3M14.5 19.5h3',
  /* A clock turned back: the colors used before. */
  penLost: 'M4 20l1-4L16 5a2 2 0 0 1 3 3L8 19ZM3 4l18 17',
  live: 'M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM8 8a5.7 5.7 0 0 0 0 8M16 8a5.7 5.7 0 0 1 0 8M5 5a9.9 9.9 0 0 0 0 14M19 5a9.9 9.9 0 0 1 0 14',
  record: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 11v5.5M12 7.5v.01',
  warning: 'M12 3.5 22 20.5H2ZM12 10v5M12 17.8v.01',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l2 2H4ZM10 21h4',
  recent: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4M12 8v4.5l3 2',
  /* A screen laid out as a workspace: a bar along the top, a tool column at the left and a panel at the right. */
  workspace: 'M3 4h18v16H3ZM3 8h18M7 8v12M16 8v12'
} as const;

/** The filled shapes some icons draw under their lines (see `SketchIcon`). */
const solids = {
  adjust: 'M12 3a9 9 0 0 1 0 18Z',
  areas: 'M12 6.24a6.5 6.5 0 0 1 0 11.52 6.5 6.5 0 0 1 0-11.52Z',
  shapesUnite: 'M3 3h12v6h6v12H9v-6H3Z',
  shapesSubtract: 'M3 3h12v6H9v6H3Z',
  shapesIntersect: 'M9 9h6v6H9Z',
  shapesExclude: 'M3 3h12v6H9v6H3ZM15 9h6v12H9v-6h6Z',
  mask: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
  alphaLock: checks,
  alphaUnlock: checks
};
