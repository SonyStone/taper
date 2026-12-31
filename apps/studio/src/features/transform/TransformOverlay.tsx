import type { Point, ViewSize } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { flat, handles as handleMarks, heldOutline, markAccent, markEdge, outward, type DrawMarks } from '../canvas-marks';
import { capturePointer } from '../../shared/ui/capturePointer';
import { placeBeside } from '../../shared/ui/placeBeside';
import { cursors, handleAngle, pointed, resizeCursor, rotateCursor } from '../pointers';
import styles from './Transform.module.css';
import { barHeight, optionsGap, TransformActions } from './TransformActions';
import { TransformNumbers } from './TransformNumbers';
import type { BoxState, TransformSettings } from './createTransform';
import {
  bendBox,
  boxPoints,
  distortBox,
  handles,
  moveBox,
  movePivot,
  moveWarpPoint,
  rotateBox,
  scaleBox,
  type BoxHandle
} from './transformDrag';
import type { TransformBounds } from './transformEdit';
import { locateOnWarp, warpCells, warpOutline, warpSide } from '@taperpaint/core/resample/warp';

/**
 * The transform box over the canvas, with its actions next to it: drag inside to move, drag a corner or edge handle to
 * scale from the opposite handle, and drag the round handle to rotate about the center (Shift snaps to 15°). Corner
 * handles keep the proportions as the settings say; Shift does the opposite. A distorted box moves its corners on their
 * own instead, and its edge handles the two corners of their edge. A warped box shows its 16 control points over a
 * grid of the bent surface instead: drag a point to bend it, a corner to move it with its edges, inside to move it. With the exact values open, a
 * crosshair shows the pivot that turns and sizes go about; dragging it moves the pivot, not the pixels. Without them the
 * middle of the box moves the pixels, as the rest of it does. Pen, mouse and touch all drag; two
 * fingers, and touches elsewhere, navigate the canvas. A drag follows the pointer over the whole window until it is released. While
 * Alt with a drag inside leaves the pixels where they are and moves a copy of them. While
 * the box is moved, only the pixels show; while any part is dragged, the actions are hidden. The canvas shows the box;
 * what is here can be pressed.
 */
export function TransformOverlay(props: {
  bounds: TransformBounds;
  box: BoxState;
  /** The box moves shapes, which cannot be distorted, warped or resampled. */
  shapes: boolean;
  /** The box moves a smart object, which cannot be warped and is distorted in perspective. */
  smartObject: boolean;
  settings: TransformSettings;
  /** Available area for the actions in canvas CSS pixels. */
  size: ViewSize & { left?: number };
  /** Document point to CSS pixels of the overlay. */
  toScreen: (point: Point) => Point;
  /** CSS pixels of the overlay to a document point. */
  toDocument: (point: Point) => Point;
  onChange: (box: BoxState) => void;
  onSettings: (patch: Partial<TransformSettings>) => void;
  onFlip: (axis: 'x' | 'y') => void;
  onRotate: () => void;
  /** Turns distorting by the corners on or off; see `Transform.distort`. */
  onDistort: (on: boolean) => void;
  /** Turns warping by a grid of points on or off; see `Transform.warp`. */
  onWarp: (on: boolean) => void;
  /** Changes the warp's patches per side; see `Transform.warpGrid`. */
  onWarpGrid: (cells: number) => void;
  /** Leaves the pixels where they are and goes on with a copy; see `Transform.stamp`. */
  onStamp: () => void;
  onReset: () => void;
  onCancel: () => void;
  onDone: () => void;
  /**
   * Two fingers came down with the first on the box: they move the view, as anywhere on the drawing. Receives the
   * presses the drawing has not had, the first finger's from where it is by now.
   */
  onFingers?: (presses: readonly PointerEvent[]) => void;
  draw: DrawMarks;
}) {
  let svg!: SVGSVGElement;
  /** Removes the window listeners of the drag in progress. */
  let release: (() => void) | undefined;
  /** What the drag in progress changes. */
  const [dragging, setDragging] = createSignal<DragKind>();
  const [numbers, setNumbers] = createSignal(false);
  onCleanup(() => release?.());
  const points = () => boxPoints(props.bounds, props.box, props.settings);
  const showsPivot = () => !props.box.corners && (numbers() || props.box.pivot !== undefined);
  props.draw('transform', () => {
    if (hidesBox(dragging())) {
      return [];
    }

    return props.box.warp ? warpMarks(props.box.warp) : boxMarks(points(), showsPivot());
  });
  const screen = () => {
    const current = points();
    const corners = current.corners.map(props.toScreen);
    const center = props.toScreen(current.center);
    // The rotation handle sits outside the top edge, away from the center on screen.
    const top = props.toScreen(current.handles[1]!.point);
    const length = Math.hypot(top.x - center.x, top.y - center.y) || 1;
    const rotation = { x: top.x + ((top.x - center.x) / length) * 32, y: top.y + ((top.y - center.y) / length) * 32 };
    return {
      corners,
      rotation,
      pivot: props.toScreen(current.pivot),
      handles: current.handles.map(({ point }) => props.toScreen(point))
    };
  };
  /** The warp's outline, grid lines and control points on screen, for a warped box. */
  const warpScreen = () => {
    const warp = props.box.warp;
    if (!warp) {
      return undefined;
    }

    const { outline } = warpOutline(warp);
    const path = (points: Point[]) =>
      points
        .map((point, index) => `${index ? 'L' : 'M'} ${props.toScreen(point).x} ${props.toScreen(point).y}`)
        .join(' ');
    return {
      outline: `${path(outline)} Z`,
      side: warpSide(warp),
      points: warp.map(props.toScreen),
      bounds: outline.map(props.toScreen)
    };
  };
  /** Place the open rows as one group so the last row clears the notices too. */
  const toolbarHeight = () =>
    barHeight + (props.box.corners || props.box.warp ? barHeight + optionsGap : 0);
  const actionsAt = () => {
    const group = { width: 524, height: toolbarHeight() + (numbers() ? numbersHeight + optionsGap : 0) };
    const warped = warpScreen();
    if (warped) {
      return placeBeside(warped.bounds, props.size, group);
    }

    const { corners, rotation } = screen();
    return placeBeside([...corners, rotation], props.size, group);
  };
  const numbersAt = () => {
    const actions = actionsAt();
    return { left: actions.left, top: actions.top + toolbarHeight() + optionsGap };
  };
  const local = (event: PointerEvent) => {
    const rect = svg.getBoundingClientRect();
    return props.toDocument({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  };
  /** Bends the warp where it is pressed, or moves it all when pressed off its surface. */
  const beginBend = (event: PointerEvent & { currentTarget: SVGElement }) => {
    const at = props.box.warp && locateOnWarp(props.box.warp, local(event));
    begin(at ? { bend: at } : 'move')(event);
  };
  /** Where a place in the box, from -1 to 1 both ways and on its middle or a handle, is on the screen. */
  const placed = (at: Point) => {
    const { center, handles: points } = boxPoints(props.bounds, props.box, props.settings);
    const index = handles.findIndex(({ x, y }) => x === at.x && y === at.y);
    return props.toScreen(index < 0 ? center : points[index]!.point);
  };
  /** The pointer over `kind`. What a distorted box is held by goes any way. */
  const cursorOf = (kind: DragKind) =>
    kind === 'rotate' ? rotateCursor(handleAngle(turning, placed))
      : typeof kind === 'object' && 'x' in kind && !props.box.corners ? resizeCursor(handleAngle(kind, placed))
      : cursors.move;
  /** Starts dragging `kind`; the drag follows the pointer until it is released or cancelled. */
  const begin = (kind: DragKind) => (event: PointerEvent & { currentTarget: SVGElement }) => {
    if (event.button !== 0 || release) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    // The pointer stays that of what is held wherever the drag goes.
    capturePointer(event);
    const { pointerId: id, currentTarget: held } = event;
    let latest: PointerEvent = event;
    const start = { box: props.box, at: local(event) };
    if (kind === 'move' && event.altKey) {
      props.onStamp();
    }

    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== id) {
        return;
      }

      latest = moved;
      const pointer = local(moved);
      if (kind === 'move') {
        props.onChange(moveBox(start.box, start.at, pointer));
      } else if (kind === 'pivot') {
        props.onChange(movePivot(props.bounds, start.box, pointer));
      } else if (kind === 'rotate') {
        props.onChange(rotateBox(props.bounds, start.box, start.at, pointer, moved.shiftKey));
        held.style.cursor = cursorOf('rotate');
      } else if ('warp' in kind) {
        if (start.box.warp) {
          props.onChange(moveWarpPoint({ ...start.box, warp: start.box.warp }, kind.warp, start.at, pointer));
        }
      } else if ('bend' in kind) {
        if (start.box.warp) {
          props.onChange(bendBox({ ...start.box, warp: start.box.warp }, kind.bend, start.at, pointer));
        }
      } else if (start.box.corners) {
        props.onChange(distortBox({ ...start.box, corners: start.box.corners }, kind, start.at, pointer));
      } else {
        const free = props.settings.proportional === moved.shiftKey;
        props.onChange(scaleBox(props.bounds, start.box, kind, pointer, free));
      }
    };
    const end = (ended: PointerEvent) => {
      if (ended.pointerId === id) {
        release?.();
      }
    };
    const second = (pressed: PointerEvent) => {
      if (event.pointerType !== 'touch' || pressed.pointerType !== 'touch' || !props.onFingers) {
        return;
      }

      release?.();
      props.onChange(start.box);
      // A press on the box or its handles would not reach the drawing under them.
      const covered = pressed.target instanceof Node && svg.contains(pressed.target);
      if (covered) {
        pressed.stopPropagation();
        pressed.preventDefault();
      }

      props.onFingers(covered ? [latest, pressed] : [latest]);
    };
    window.addEventListener('pointerdown', second, { capture: true });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    setDragging(kind);
    release = () => {
      window.removeEventListener('pointerdown', second, { capture: true });
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setDragging(undefined);
      release = undefined;
    };
  };

  return (
    <div class={styles.layer}>
      <svg
        ref={svg}
        class={styles.overlay}
        aria-label="Transform box"
        data-moving={hidesBox(dragging()) ? 'true' : 'false'}
      >
        <Show when={warpScreen()}>
          {(warped) => (
            <>
              <path class={styles.body} style={{ cursor: cursors.move }} d={warped().outline} onPointerDown={beginBend} />
              {/* Rows by position keep each point's element while the warp changes. */}
              <For each={warpIndices(warped().side)}>
                {(index) => (
                  <circle
                    class={styles.handle}
                    cx={warped().points[index]!.x}
                    cy={warped().points[index]!.y}
                    r={10}
                    aria-label="Warp point"
                    style={{ cursor: cursors.move }}
                    onPointerDown={begin({ warp: index })}
                  />
                )}
              </For>
            </>
          )}
        </Show>
        <Show when={!props.box.warp}>
          <polygon
            class={styles.body}
            style={{ cursor: cursors.move }}
            points={screen()
              .corners.map(({ x, y }) => `${x},${y}`)
              .join(' ')}
            onPointerDown={begin('move')}
          />
          {/* A fixed list keeps each handle's element while the box changes. */}
          <For each={handles}>
            {(handle, index) => (
              <rect
                class={styles.handle}
                x={screen().handles[index()]!.x - 10}
                y={screen().handles[index()]!.y - 10}
                width={20}
                height={20}
                aria-label="Scale handle"
                onPointerEnter={pointed(() => cursorOf(handle))}
                onPointerDown={begin(handle)}
              />
            )}
          </For>
          <Show when={showsPivot()}>
            <circle
              class={styles.pivot}
              cx={screen().pivot.x}
              cy={screen().pivot.y}
              r={10}
              aria-label="Pivot"
              style={{ cursor: cursors.move }}
              role="slider"
              onPointerDown={begin('pivot')}
            />
          </Show>
          <circle
            class={styles.rotate}
            cx={screen().rotation.x}
            cy={screen().rotation.y}
            r={12}
            aria-label="Rotate handle"
            onPointerEnter={pointed(() => cursorOf('rotate'))}
            onPointerDown={begin('rotate')}
          />
        </Show>
      </svg>
      <Show when={!dragging()}>
        <TransformActions
          placement={actionsAt()}
          settings={props.settings}
          onSettings={props.onSettings}
          onFlip={props.onFlip}
          onRotate={props.onRotate}
          shapes={props.shapes}
          smartObject={props.smartObject}
          distorted={props.box.corners !== undefined && !props.box.warp}
          perspective={props.settings.perspective}
          onDistort={props.onDistort}
          warped={props.box.warp !== undefined}
          onWarp={props.onWarp}
          warpCells={props.box.warp ? warpCells(props.box.warp) : 1}
          onWarpGrid={props.onWarpGrid}
          numbers={numbers()}
          onNumbers={setNumbers}
          onStamp={props.onStamp}
          onReset={props.onReset}
          onCancel={props.onCancel}
          onDone={props.onDone}
        />
        <Show when={numbers()}>
          <TransformNumbers
            placement={numbersAt()}
            box={props.box}
            settings={props.settings}
            onChange={props.onChange}
          />
        </Show>
      </Show>
    </div>
  );
}

/**
 * What a drag changes: the whole box, its rotation, its pivot, a box handle, a warp control point, or the warp's
 * surface at a point `bend` (`u`, `v` from 0 to 1).
 */
type DragKind = 'move' | 'rotate' | 'pivot' | BoxHandle | { warp: number } | { bend: Point };

/**
 * Whether a drag hides the box so that only the pixels show: moving, turning, scaling and distorting do; moving the
 * pivot and bending a warp keep their guides in view.
 */
function hidesBox(kind: DragKind | undefined) {
  return kind !== undefined && kind !== 'pivot' && !(typeof kind === 'object' && ('warp' in kind || 'bend' in kind));
}

/** The box with its handles, the round one that turns it and, as long as it `pivots`, the point it turns about. */
function boxMarks({ corners, center, handles, pivot }: ReturnType<typeof boxPoints>, pivots: boolean): CanvasMark[] {
  const top = handles[1]!.point;
  const turn = outward(center, top, 32);
  return [
    ...heldOutline(corners),
    { kind: 'stem', at: [top.x, top.y], offset: turn, color: markEdge, width: 3.5 },
    { kind: 'stem', at: [top.x, top.y], offset: turn, color: markAccent, width: 1.5 },
    handleMarks(handles.map(({ point }) => point), { size: 15 }),
    ...(pivots
      ? [{ kind: 'points', points: flat([pivot]), shape: 'target', size: 19, fill: '#ffffff88', color: markAccent, width: 1.5 } as const]
      : []),
    handleMarks([top], { shape: 'circle', size: 19, offset: turn })
  ];
}

/** The bent surface with its grid, and its control points on the stems that join them to the anchors. */
export function warpMarks(warp: readonly Point[]): CanvasMark[] {
  const { outline, lines } = warpOutline(warp);
  const side = warpSide(warp);
  // Stems from each anchor, where patches meet, to the handle points beside it.
  const stems = warp.flatMap((anchor, index) => {
    const column = index % side,
      row = Math.floor(index / side);
    if (!isAnchor(index, side)) {
      return [];
    }

    return [
      [column - 1, row],
      [column + 1, row],
      [column, row - 1],
      [column, row + 1]
    ]
      .filter(([x, y]) => x! >= 0 && x! < side && y! >= 0 && y! < side)
      .flatMap(([x, y]) => [anchor, warp[y! * side + x!]!]);
  });
  return [
    ...heldOutline(outline),
    ...lines.map((line): CanvasMark => ({ kind: 'line', points: flat(line), color: `${markAccent}b3`, width: 1 })),
    { kind: 'segments', points: flat(stems), color: `${markAccent}99`, width: 1, dash: [3, 3] },
    // Anchors are larger.
    handleMarks(warp.filter((_, index) => !isAnchor(index, side)), { shape: 'circle', size: 11 }),
    handleMarks(warp.filter((_, index) => isAnchor(index, side)), { shape: 'circle', size: 15 })
  ];
}

/** Indices of the control points of a warp with `side` points per side. */
function warpIndices(side: number) {
  return Array.from({ length: side * side }, (_, index) => index);
}

/** Whether control point `index` is an anchor, where patches meet. */
function isAnchor(index: number, side: number) {
  return (index % side) % 3 === 0 && Math.floor(index / side) % 3 === 0;
}

/** The handle whose side the one that turns the box stands out from. */
const turning = { x: 0, y: -1 };

/** Approximate height of the exact values, for placing them. */
const numbersHeight = 44;
