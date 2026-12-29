import type { ViewSize } from '@taperpaint/core/camera';
import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { FloatingBar, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { combinations, type Combination } from './combineShapes';
import { maxLineWidth, shapeKinds, type ShapeLook, type ShapeSettings, type ShapeStyle } from './createShapes';
import styles from './Shapes.module.css';

/**
 * The shape tool's bar over the canvas: what a drag draws, the fill and the line of the selected shape or of the next
 * one, and what else can be done with a selected one. A press of a color gives that paint the current color, and takes
 * the paint away if it has it already. The text tool has the same bar, with its own controls as `children`.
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
  onSeveral: (on: boolean) => void;
  onCombine: (how: Combination) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  children?: JSX.Element;
}) {
  return (
    <FloatingBar ref={props.ref} label={props.label ?? 'Shapes'} wrap placement={placeAtBottom(props.area)}>
      <Show when={props.kind !== undefined}>
        <For each={shapeKinds}>
          {(kind) => (
            <button
              type="button"
              aria-label={kinds[kind].label}
              title={kinds[kind].title}
              aria-pressed={props.kind === kind ? 'true' : 'false'}
              onClick={() => props.onKind(kind)}
            >
              <SketchIcon name={kinds[kind].icon} size={20} />
            </button>
          )}
        </For>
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
      <Show when={props.paints && props.look.kind !== 'line'}>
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
      <Show when={props.paints && props.look.stroke}>
        <Length
          label="Line width"
          value={props.look.width}
          min={1}
          onPreview={(width) => props.onPreview(width === undefined ? undefined : { width })}
          onChange={(width) => props.onStyle({ width })}
        />
      </Show>
      <Show when={props.selected > 0}>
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
      <Show when={props.look.kind === 'rect'}>
        <Length
          label="Corner radius"
          icon="corner"
          value={props.look.radius}
          min={0}
          onPreview={(radius) => props.onPreview(radius === undefined ? undefined : { radius })}
          onChange={(radius) => props.onStyle({ radius })}
        />
      </Show>
      <Show when={props.selected > 1}>
        <FloatingBarSeparator />
        <For each={combinations}>
          {(how) => (
            <button type="button" aria-label={combined[how].label} title={combined[how].title} onClick={() => props.onCombine(how)}>
              <SketchIcon name={combined[how].icon} size={20} />
            </button>
          )}
        </For>
      </Show>
      <Show when={props.selected > 0}>
        <FloatingBarSeparator />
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
  shown: string | undefined;
  color: string;
  /** The shape has no other paint, and would vanish without this one. */
  only: boolean;
  onChange: (color: string | null) => void;
}) {
  const removes = () => props.shown?.toLowerCase() === props.color.toLowerCase();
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
        style={{ '--paint': props.shown ?? 'transparent' }}
      />
    </button>
  );
}

function Length(props: {
  label: string;
  icon?: SketchIconName;
  value: number;
  min: number;
  onPreview: (value: number | undefined) => void;
  onChange: (value: number) => void;
}) {
  return (
    <span class={styles.length} title={props.label}>
      <Show when={props.icon}>{(icon) => <SketchIcon name={icon()} size={16} />}</Show>
      <ScrubNumber
        label={props.label}
        min={props.min}
        max={maxLineWidth}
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

const combined: Record<Combination, { label: string; title: string; icon: SketchIconName }> = {
  unite: { label: 'Unite', title: 'Unite: one shape of all of their area', icon: 'shapesUnite' },
  subtract: { label: 'Subtract', title: 'Subtract: cut the upper shapes out of the lowest', icon: 'shapesSubtract' },
  intersect: { label: 'Intersect', title: 'Intersect: keep what all of them cover', icon: 'shapesIntersect' },
  exclude: { label: 'Exclude', title: 'Exclude: keep what only one of them covers', icon: 'shapesExclude' }
};

const kinds: Record<ShapeSettings['kind'], { label: string; title: string; icon: SketchIconName }> = {
  select: { label: 'Select shapes', title: 'Select: press a shape to move it, drag beside shapes to select those in a box', icon: 'select' },
  pen: { label: 'Pen', title: 'Pen: draw point by point, or change the points of the selected shape · P', icon: 'penCurve' },
  pencil: { label: 'Pencil', title: 'Pencil: draw a line by hand, which becomes a clean one · N', icon: 'pencil' },
  width: { label: 'Line widths', title: 'Line widths: drag away from the line to make it wider there · Shift+W', icon: 'widthLine' },
  reshape: { label: 'Reshape', title: 'Reshape: push the outline of a shape by hand · R', icon: 'reshape' },
  rect: { label: 'Rectangle', title: 'Rectangle: drag to draw, Shift for a square', icon: 'shapeRect' },
  ellipse: { label: 'Ellipse', title: 'Ellipse: drag to draw, Shift for a circle', icon: 'shapeEllipse' },
  line: { label: 'Line', title: 'Line: drag to draw, Shift for straight ones', icon: 'shapeLine' }
};
