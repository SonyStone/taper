import type { ViewSize } from '@taperpaint/core/camera';
import { channels, isGradient, type Gradient, type Paint } from '@taperpaint/core/vectorPaint';
import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { FloatingBar, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { Flyout, FlyoutIcon, FlyoutItem, FlyoutRow } from '../../shared/ui/Flyout';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { alignedAtLeast, alignments, orderSteps, type Alignment, type OrderStep } from './arrangeShapes';
import { outlinedParts, type Outlined } from './outlineShapes';
import { combinations, type Combination } from './combineShapes';
import { LineStyle } from './LineStyle';
import { maxLineWidth, shapeKinds, type ShapeLook, type ShapeSettings, type ShapeStyle } from './createShapes';
import styles from './Shapes.module.css';

/**
 * The shape tool's bar over the canvas: what a drag draws, the fill and the line of the selected shape or of the next
 * one, and what else can be done with a selected one. A press of a color gives that paint the current color, and takes
 * the paint away if it has it already. The rectangle, the ellipse and the line share a button that shows the last one, and
 * the ways to combine shapes another, as do those to order and align them. The text tool has the same bar, with its own controls as `children`.
 */
export function ShapeBar(props: {
  ref?: (element: HTMLDivElement) => void;
  label?: string;
  /** What a drag draws; undefined for a tool that draws no shapes. */
  kind: ShapeSettings['kind'] | undefined;
  look: ShapeLook;
  /** The current color, `#rrggbb`. */
  color: string;
  /** Whether there is a fill and a line to choose. */
  paints: boolean;
  /** How many shapes are selected, to be copied, deleted and, if several, combined. */
  selected: number;
  /** Whether taps add to what is selected; undefined where nothing is selected with taps. */
  several?: boolean;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onKind: (kind: ShapeSettings['kind']) => void;
  onStyle: (style: ShapeStyle) => void;
  /** Receives a style while it is dragged, and nothing once it is dropped. */
  onPreview: (style: ShapeStyle | undefined) => void;
  /** The brushes to paint the selected strokes with, by preset id, the one in use first. */
  brushes: readonly { id: string; name: string }[];
  onBrush: (preset: string) => void;
  /** What chooses the drawing that the line is made of, for the menu of line styles. */
  drawings: JSX.Element;
  /** Keeps the selected shapes as such a drawing, where that can be done. */
  canMakeDrawing: boolean;
  /** Resolves to what it is called, or to nothing where that failed. */
  onMakeDrawing: () => Promise<string | undefined>;
  onSeveral: (on: boolean) => void;
  onCombine: (how: Combination) => void;
  /** Whether the selected shapes have others of their layer to go over or under. */
  canOrder: (step: OrderStep) => boolean;
  onOrder: (step: OrderStep) => void;
  onAlign: (how: Alignment) => void;
  /** Whether the box around the selected shapes is turned, and whether it can be turned otherwise. */
  turned: boolean;
  canTurn: () => boolean;
  onTurn: () => void;
  /** Puts the selected shapes in place by two lines. */
  onTwoLines: () => void;
  /** Whether shapes snap to others. */
  snaps: boolean;
  onSnaps: (on: boolean) => void;
  /** Whether the selected shapes have letters or lines to make paths of. */
  canOutline: (what: Outlined) => boolean;
  onOutline: (what: Outlined) => void;
  /** Shows an outline beside the selected shapes, in place of this bar. */
  onParallel: () => void;
  /** Bends the selected shapes by a grid; that of strokes would have to paint them again and again. */
  onBend: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  children?: JSX.Element;
}) {
  /** The drawing that was just made of what is selected. */
  const [made, setMade] = createSignal((): string | undefined => {
    void props.selected;
    return undefined;
  });
  /** The shape a drag draws, or drew last. */
  const drawn = createMemo<DrawnKind>((before) => drawnKinds.find((kind) => kind === props.kind) ?? before ?? 'rect');

  /** Colors of a gradient have an opacity of their own, which is easily taken for that of the shape. */
  const shades = () => props.kind === 'gradient';

  return (
    <FloatingBar ref={props.ref} label={props.label ?? 'Shapes'} wrap placement={placeAtBottom(props.area)}>
      <Show when={props.kind !== undefined}>
        <For each={shapeKinds.filter((kind) => !drawnKinds.some((drawn) => drawn === kind))}>
          {(kind) => (
            <button
              type="button"
              aria-label={kinds[kind].label}
              title={kinds[kind].title}
              aria-pressed={props.kind === kind ? 'true' : 'false'}
              disabled={(kind === 'gradient' || kind === 'areas') && props.look.strokes}
              onClick={() => props.onKind(kind)}
            >
              <SketchIcon name={kinds[kind].icon} size={20} />
            </button>
          )}
        </For>
        <Flyout
          label="Draw a shape"
          title={kinds[drawn()].title}
          pressed={props.kind === drawn()}
          face={<SketchIcon name={kinds[drawn()].icon} size={20} />}
        >
          {(close) => (
            <For each={drawnKinds}>
              {(kind) => (
                <FlyoutItem
                  icon={kinds[kind].icon}
                  label={kinds[kind].label}
                  checked={props.kind === kind}
                  onClick={() => {
                    props.onKind(kind);
                    close();
                  }}
                />
              )}
            </For>
          )}
        </Flyout>
        <Show when={props.several !== undefined}>
          <button
            type="button"
            aria-label="Select several"
            title="Select several: taps add to what is selected, as with Shift"
            aria-pressed={props.several ? 'true' : 'false'}
            onClick={() => props.onSeveral(!props.several)}
          >
            <SketchIcon name="several" size={20} />
          </button>
        </Show>
        <FloatingBarSeparator />
      </Show>
      {props.children}
      <Show when={props.paints && props.look.kind !== 'line' && !props.look.strokes}>
        <PaintButton
          name="Fill"
          shown={props.look.fill}
          color={props.color}
          only={!props.look.stroke}
          onChange={(fill) => props.onStyle({ fill })}
        />
      </Show>
      <Show when={props.paints}>
        <PaintButton
          name="Line"
          hollow
          shown={props.look.stroke}
          color={props.color}
          only={props.look.kind === 'line' || !props.look.fill}
          onChange={(stroke) => props.onStyle({ stroke })}
        />
      </Show>
      <Show when={props.paints && props.look.stroke && (!props.look.strokes || props.selected > 0)}>
        <Length
          label="Line width"
          value={props.look.width}
          min={1}
          onPreview={(width) => props.onPreview(width === undefined ? undefined : { width })}
          onChange={(width) => props.onStyle({ width })}
        />
        <Show when={!props.look.strokes}>
          <LineStyle dash={props.look.dash} cap={props.look.cap} drawn={!!props.look.art} drawings={props.drawings} onPreview={props.onPreview} onStyle={props.onStyle} />
        </Show>
      </Show>
      <Show when={props.look.strokes && props.selected > 0}>
        <Flyout
          label="Brush of the stroke"
          title={props.look.brush === undefined ? 'Brush: paint the stroke with another one' : `Brush: ${props.look.brush}`}
          face={<SketchIcon name="brush" size={20} />}
        >
          {(close) => (
            <For each={props.brushes}>
              {(brush) => (
                <FlyoutItem
                  icon="brush"
                  label={brush.name}
                  checked={props.look.brush === brush.name}
                  onClick={() => {
                    props.onBrush(brush.id);
                    close();
                  }}
                />
              )}
            </For>
          )}
        </Flyout>
      </Show>
      <Show when={props.selected > 0 && !shades() && !props.look.strokes}>
        <span class={styles.length} title="Opacity of the shape">
          <ScrubNumber
            label="Shape opacity"
            min={0}
            max={100}
            unit="%"
            value={Math.round(props.look.opacity * 100)}
            onInput={(value) => props.onPreview({ opacity: value / 100 })}
            onCancel={() => props.onPreview(undefined)}
            onChange={(value) => props.onStyle({ opacity: value / 100 })}
          />
        </span>
      </Show>
      <Show when={props.selected > 0 && !shades() && !props.look.strokes}>
        <Length
          label="Soft edges"
          icon="softEdge"
          value={props.look.soft}
          min={0}
          max={maxSoft}
          onPreview={(soft) => props.onPreview(soft === undefined ? undefined : { soft })}
          onChange={(soft) => props.onStyle({ soft })}
        />
      </Show>
      <Show when={props.look.kind === 'rect' && !shades()}>
        <Length
          label="Corner radius"
          icon="corner"
          value={props.look.radius}
          min={0}
          onPreview={(radius) => props.onPreview(radius === undefined ? undefined : { radius })}
          onChange={(radius) => props.onStyle({ radius })}
        />
      </Show>
      <Show when={props.selected > 0}>
        <FloatingBarSeparator />
      </Show>
      <Show when={props.selected > 1 && !props.look.strokes}>
        <Flyout label="Combine shapes" title="Combine the selected shapes into one" face={<SketchIcon name="shapesUnite" size={20} />}>
          {(close) => (
            <For each={combinations}>
              {(how) => (
                <FlyoutItem
                  icon={combined[how].icon}
                  label={combined[how].label}
                  onClick={() => {
                    props.onCombine(how);
                    close();
                  }}
                />
              )}
            </For>
          )}
        </Flyout>
      </Show>
      <Show when={props.selected > 0 && (props.canMakeDrawing || outlinedParts.some((what) => props.canOutline(what)))}>
        <Flyout label="Make paths" title="Make paths of letters or lines, or a drawing that lines are made of" face={<SketchIcon name="outlines" size={20} />}>
          {(close) => (
            <>
              <For each={outlinedParts}>
                {(what) => (
                  <FlyoutItem
                    icon={paths[what].icon}
                    label={paths[what].label}
                    shortcut={paths[what].shortcut}
                    disabled={!props.canOutline(what)}
                    onClick={() => {
                      props.onOutline(what);
                      close();
                    }}
                  />
                )}
              </For>
              <FlyoutItem
                icon="lineAround"
                label={made() ? `Kept as ${made()}, in the line styles` : 'Drawing for lines'}
                disabled={!props.canMakeDrawing || !!made()}
                onClick={() => void props.onMakeDrawing().then(setMade)}
              />
            </>
          )}
        </Flyout>
      </Show>
      <Show when={props.selected > 0}>
        <Flyout label="Arrange shapes" title="Arrange: over or under other shapes, and in line" face={<SketchIcon name="arrange" size={20} />}>
          {(close) => (
            <>
              <For each={orderSteps}>
                {(step) => (
                  <FlyoutItem
                    icon={ordered[step].icon}
                    label={ordered[step].label}
                    shortcut={ordered[step].shortcut}
                    disabled={!props.canOrder(step)}
                    onClick={() => {
                      props.onOrder(step);
                      // A step is often one of several.
                      if (step === 'front' || step === 'back') {
                        close();
                      }
                    }}
                  />
                )}
              </For>
              <Show when={props.selected > 1}>
                <For each={alignmentRows}>
                  {(row) => (
                    <FlyoutRow label={row.label}>
                      <For each={alignments.filter((how) => row.has(how))}>
                        {(how) => (
                          <FlyoutIcon
                            icon={inLine[how].icon}
                            label={inLine[how].label}
                            disabled={props.selected < alignedAtLeast(how)}
                            onClick={() => props.onAlign(how)}
                          />
                        )}
                      </For>
                    </FlyoutRow>
                  )}
                </For>
              </Show>
              <FlyoutItem
                icon="twoLines"
                label="Place by two lines"
                onClick={() => {
                  props.onTwoLines();
                  close();
                }}
              />
              <FlyoutItem icon="boxTurned" label="Box along the shape" switches checked={props.turned} disabled={!props.canTurn()} onClick={() => props.onTurn()} />
              <FlyoutItem icon="snap" label="Snap to others" switches checked={props.snaps} onClick={() => props.onSnaps(!props.snaps)} />
            </>
          )}
        </Flyout>
        <button type="button" aria-label="Parallel outline" title="Parallel outline: a line around the shape, inside of it or beside a line" onClick={() => props.onParallel()}>
          <SketchIcon name="parallel" size={20} />
        </button>
        <Show when={!props.look.strokes}>
          <button type="button" aria-label="Bend" title="Bend the selected shapes together by a grid of points" onClick={() => props.onBend()}>
            <SketchIcon name="warp" size={20} />
          </button>
        </Show>
        <button type="button" aria-label="Duplicate the shape" title="Duplicate" onClick={() => props.onDuplicate()}>
          <SketchIcon name="copy" size={20} />
        </button>
        <button type="button" aria-label="Delete the shape" title="Delete · Del" onClick={() => props.onRemove()}>
          <SketchIcon name="trash" size={20} />
        </button>
      </Show>
    </FloatingBar>
  );
}

/** The fill or the line: its color, or a struck-through swatch for none. */
function PaintButton(props: {
  name: 'Fill' | 'Line';
  hollow?: boolean;
  shown: Paint | undefined;
  color: string;
  /** The shape has no other paint, and would vanish without this one. */
  only: boolean;
  onChange: (color: string | null) => void;
}) {
  const removes = () => typeof props.shown === 'string' && props.shown.toLowerCase() === props.color.toLowerCase();
  const title = () => {
    if (!props.shown) {
      return `${props.name}: none. Press to add it in the current color`;
    }

    return removes()
      ? props.only ? `${props.name}. Without it the shape would not show` : `${props.name}. Press to take it away`
      : `${props.name}. Press to give it the current color`;
  };

  return (
    <button
      type="button"
      aria-label={props.name}
      title={title()}
      aria-pressed={props.shown ? 'true' : 'false'}
      class={styles.paint}
      // The keyboard stays with text that is being written.
      onMouseDown={(event) => event.preventDefault()}
      disabled={removes() && props.only}
      onClick={() => props.onChange(removes() ? null : props.color)}
    >
      <span
        class={styles.swatch}
        data-hollow={props.hollow ? '' : undefined}
        data-none={props.shown ? undefined : ''}
        data-gradient={isGradient(props.shown) ? '' : undefined}
        style={{ '--paint': isGradient(props.shown) ? swatchOf(props.shown) : (props.shown ?? 'transparent') }}
      />
    </button>
  );
}

/** The colors of a gradient from left to right, or from the middle outwards. */
function swatchOf({ kind, stops }: Gradient): string {
  const colors = stops.map(({ at, color, alpha = 1 }) => `rgb(${channels(color).join(' ')} / ${alpha}) ${at * 100}%`).join(', ');
  return kind === 'radial' ? `radial-gradient(circle, ${colors})` : `linear-gradient(to right, ${colors})`;
}

function Length(props: {
  label: string;
  icon?: SketchIconName;
  value: number;
  min: number;
  /** That of a line by default. */
  max?: number;
  onPreview: (value: number | undefined) => void;
  onChange: (value: number) => void;
}) {
  return (
    <span class={styles.length} title={props.label}>
      <Show when={props.icon}>{(icon) => <SketchIcon name={icon()} size={16} />}</Show>
      <ScrubNumber
        label={props.label}
        min={props.min}
        max={props.max ?? maxLineWidth}
        rate={0.5}
        scale={props.min > 0 ? 'log' : undefined}
        unit="px"
        value={props.value}
        onInput={(value) => props.onPreview(value)}
        onCancel={() => props.onPreview(undefined)}
        onChange={(value) => props.onChange(value)}
      />
    </span>
  );
}

/** How far edges run out at most, in pixels of the drawing. */
const maxSoft = 200;

const combined: Record<Combination, { label: string; icon: SketchIconName }> = {
  unite: { label: 'Unite', icon: 'shapesUnite' },
  subtract: { label: 'Subtract from the lowest', icon: 'shapesSubtract' },
  intersect: { label: 'Keep the overlap', icon: 'shapesIntersect' },
  exclude: { label: 'Remove the overlap', icon: 'shapesExclude' }
};

const ordered: Record<OrderStep, { label: string; shortcut: string; icon: SketchIconName }> = {
  front: { label: 'To the front', shortcut: 'Ctrl+Shift+]', icon: 'orderFront' },
  forward: { label: 'Forward', shortcut: 'Ctrl+]', icon: 'orderForward' },
  backward: { label: 'Backward', shortcut: 'Ctrl+[', icon: 'orderBackward' },
  back: { label: 'To the back', shortcut: 'Ctrl+Shift+[', icon: 'orderBack' }
};

const inLine: Record<Alignment, { label: string; icon: SketchIconName }> = {
  left: { label: 'Align left sides', icon: 'shapesLeft' },
  center: { label: 'Align middles side to side', icon: 'shapesCenter' },
  right: { label: 'Align right sides', icon: 'shapesRight' },
  top: { label: 'Align tops', icon: 'shapesTop' },
  middle: { label: 'Align middles top to bottom', icon: 'shapesMiddle' },
  bottom: { label: 'Align bottoms', icon: 'shapesBottom' },
  'gaps-x': { label: 'Even gaps side to side', icon: 'gapsAcross' },
  'gaps-y': { label: 'Even gaps top to bottom', icon: 'gapsDown' }
};

/** What moves shapes sideways, and what moves them up and down. */
const alignmentRows = [
  { label: 'Side to side', has: (how: Alignment) => ['left', 'center', 'right', 'gaps-x'].includes(how) },
  { label: 'Top to bottom', has: (how: Alignment) => ['top', 'middle', 'bottom', 'gaps-y'].includes(how) }
];

const paths: Record<Outlined, { label: string; shortcut?: string; icon: SketchIconName }> = {
  letters: { label: 'Letters to paths', shortcut: 'Ctrl+Shift+O', icon: 'text' },
  line: { label: 'Line to a filled path', icon: 'outlines' }
};

/** What a drag from corner to corner or end to end draws. */
const drawnKinds = ['rect', 'ellipse', 'line'] as const satisfies readonly ShapeSettings['kind'][];
type DrawnKind = (typeof drawnKinds)[number];

const kinds: Record<ShapeSettings['kind'], { label: string; title: string; icon: SketchIconName }> = {
  select: { label: 'Select shapes', title: 'Select: press a shape to move it, drag beside shapes to select those in a box', icon: 'select' },
  pen: { label: 'Pen', title: 'Pen: draw point by point, or change the points of the selected shape · P', icon: 'penCurve' },
  pencil: { label: 'Pencil', title: 'Pencil: draw a line by hand, which becomes a clean one · N', icon: 'pencil' },
  width: { label: 'Line widths', title: 'Line widths: drag away from the line to make it wider there · Shift+W', icon: 'widthLine' },
  reshape: { label: 'Reshape', title: 'Reshape: push, twirl, smooth or thicken the outline of a shape with a brush · R', icon: 'reshape' },
  gradient: { label: 'Gradient', title: 'Gradient: drag over a shape to paint it with colors that run into each other · Shift+G', icon: 'gradientHandles' },
  areas: { label: 'Areas', title: 'Areas: fill what lies between lines, and join or cut parts of shapes · K', icon: 'areas' },
  rect: { label: 'Rectangle', title: 'Rectangle: drag to draw, Shift for a square', icon: 'shapeRect' },
  ellipse: { label: 'Ellipse', title: 'Ellipse: drag to draw, Shift for a circle', icon: 'shapeEllipse' },
  line: { label: 'Line', title: 'Line: drag to draw, Shift for straight ones', icon: 'shapeLine' }
};
