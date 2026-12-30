import type { LineDash } from '@taperpaint/core/vectorDashes';
import { For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Flyout, FlyoutIcon, FlyoutItem, FlyoutRow } from '../../shared/ui/Flyout';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import type { ShapeLook, ShapeStyle } from './createShapes';
import styles from './Shapes.module.css';

/**
 * The button of the bar of shapes for how the line looks along its way: solid, of dashes or of dots, how long those and
 * their gaps are, in widths of the line, and its ends. What is chosen here goes evenly around a shape and from end to
 * end of a line; the dashes of an SVG file stay as they were until they are chosen anew. A line can be made of a drawing
 * instead.
 */
export function LineStyle(props: {
  dash: LineDash | undefined;
  cap: ShapeLook['cap'];
  onStyle: (style: ShapeStyle) => void;
  /** Receives a style while it is dragged, and nothing once it is dropped. */
  onPreview: (style: ShapeStyle | undefined) => void;
  /** Whether the line is made of a drawing, and what chooses that. */
  drawn: boolean;
  drawings: JSX.Element;
}) {
  const kind = () => kindOf(props.dash);
  /** The dashes with another first dash, or gap after it. */
  const withLength = (index: 0 | 1, length: number): ShapeStyle => {
    const { pattern, ...dash } = props.dash!;
    return { dash: { ...dash, pattern: pattern.map((before, at) => (at === index ? length : before)) } };
  };

  return (
    <Flyout label="Line style" title="Line style: dashes, dots and the ends of the line" face={<SketchIcon name={props.drawn ? 'widthTaper' : kinds[kind()].icon} size={20} />}>
      {() => (
        <>
          <For each={['solid', 'dashes', 'dots'] as const}>
            {(name) => (
              <FlyoutItem
                icon={kinds[name].icon}
                label={kinds[name].label}
                checked={!props.drawn && kind() === name}
                onClick={() => {
                  // Of several shapes others may have dashes still.
                  if (props.drawn || kind() !== name || name === 'solid') {
                    props.onStyle({ ...kinds[name].style, art: null });
                  }
                }}
              />
            )}
          </For>
          <Show when={!props.drawn && props.dash}>
            {(dash) => (
              <div class={styles.dashes}>
                <Show when={kind() === 'dashes'}>
                  <DashLength
                    label="Dash length" value={dash().pattern[0]!} min={0.1}
                    onPreview={(length) => props.onPreview(length === undefined ? undefined : withLength(0, length))}
                    onChange={(length) => props.onStyle(withLength(0, length))}
                  />
                </Show>
                <DashLength
                  label="Gap length" value={dash().pattern[1]!} min={0.1}
                  onPreview={(length) => props.onPreview(length === undefined ? undefined : withLength(1, length))}
                  onChange={(length) => props.onStyle(withLength(1, length))}
                />
              </div>
            )}
          </Show>
          <Show when={!props.drawn}>
            <FlyoutRow label="Ends of the line">
              <For each={ends}>
                {({ cap, label, icon }) => (
                  // A dot is all ends, and nothing without them.
                  <FlyoutIcon icon={icon} label={label} checked={(props.cap ?? null) === cap} disabled={cap === 'butt' && kind() === 'dots'} onClick={() => props.onStyle({ cap })} />
                )}
              </For>
            </FlyoutRow>
          </Show>
          {props.drawings}
        </>
      )}
    </Flyout>
  );
}

function DashLength(props: { label: string; value: number; min: number; onPreview: (length: number | undefined) => void; onChange: (length: number) => void }) {
  return (
    <label class={styles.dashLength} title={`${props.label}, in widths of the line`}>
      <span>{props.label.split(' ')[0]}</span>
      <ScrubNumber
        label={props.label}
        min={props.min}
        max={50}
        step={0.1}
        scale="log"
        unit="×"
        value={Math.round(props.value * 100) / 100}
        onInput={(value) => props.onPreview(value)}
        onCancel={() => props.onPreview(undefined)}
        onChange={(value) => props.onChange(value)}
      />
    </label>
  );
}

function kindOf(dash: LineDash | undefined): keyof typeof kinds {
  return !dash ? 'solid' : dash.pattern.some((length, index) => index % 2 === 0 && length) ? 'dashes' : 'dots';
}

const kinds = {
  solid: { label: 'Solid line', icon: 'lineSolid', style: { dash: null } },
  dashes: { label: 'Dashes', icon: 'lineDashed', style: { dash: { pattern: [3, 3], fits: true } } },
  dots: { label: 'Dots', icon: 'lineDotted', style: { dash: { pattern: [0, 2], fits: true }, cap: null } }
} satisfies Record<string, { label: string; icon: SketchIconName; style: ShapeStyle }>;

const ends = [
  { cap: null, label: 'Round ends', icon: 'endRound' },
  { cap: 'butt', label: 'Flat ends', icon: 'endFlat' },
  { cap: 'square', label: 'Square ends', icon: 'endSquare' }
] as const satisfies readonly { cap: ShapeStyle['cap']; label: string; icon: SketchIconName }[];
