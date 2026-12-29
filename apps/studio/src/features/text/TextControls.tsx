import { For, Show } from 'solid-js';
import { FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { FontPicker, weightOf, type Fonts } from '../fonts';
import { lineHeights, textAligns, textSizes, trackings } from './createText';
import type { TextStyle } from './writtenText';
import styles from './Text.module.css';

/** How text looks, as buttons and fields of a floating bar: of the text being written, or the selected or the next one. */
export function TextControls(props: {
  look: TextStyle;
  fonts: Fonts;
  /** Text can be written in the font of `look`. */
  ready: boolean;
  /** The name of the font that is being brought. */
  awaited: string | undefined;
  onStyle: (style: Partial<TextStyle>) => void;
  /** Receives a style while it is dragged, and nothing once it is dropped. */
  onPreview: (style: Partial<TextStyle> | undefined) => void;
  /** Selects all of the text being written, for a look that is for all of it; undefined while none is. */
  onSelectAll: (() => void) | undefined;
  /** The list of fonts closed, and the keyboard may go back to the text. */
  onFontsClosed: () => void;
}) {
  /** Pressing Bold would change nothing. A font that is not here may have what it takes. */
  const plainOnly = () => weights().length > 0 && weights().every((weight) => weight < 600);
  const has = (style: 'bold' | 'italic' | 'underline' | 'strike') => (style === 'bold' ? weightOf(props.look) >= 600 : props.look[style]);
  const weights = () => props.fonts.device().find(({ name }) => name === props.look.font)?.weights ?? [];

  return (
    <>
      <Show when={props.onSelectAll}>
        {(selectAll) => (
          <button
            type="button"
            aria-label="Select all text"
            title="Select all text · Ctrl/Cmd+A. A look is for the selected letters, or for those typed next"
            onMouseDown={keepFocus}
            onClick={() => selectAll()()}
          >
            <SketchIcon name="selectAll" size={20} />
          </button>
        )}
      </Show>
      <FontPicker
        fonts={props.fonts}
        font={props.look.font}
        awaited={props.awaited}
        ready={props.ready}
        onPick={(font) => props.onStyle({ font })}
        onClose={props.onFontsClosed}
      />
      {/* What Bold does not reach. */}
      <Show when={weights().some((weight) => weight !== 400 && weight !== 700)}>
        <select
          class={styles.weight}
          aria-label="Weight"
          title="Weight"
          value={String(weightOf(props.look))}
          onChange={(event) => props.onStyle({ weight: Number(event.currentTarget.value) })}
        >
          <For each={weights()}>
            {(weight) => <option value={weight} selected={weightOf(props.look) === weight}>{weightNames[weight] ?? weight}</option>}
          </For>
        </select>
      </Show>
      <Value
        label="Text size"
        unit="px"
        value={props.look.size}
        range={textSizes}
        onPreview={(size) => props.onPreview(size === undefined ? undefined : { size })}
        onChange={(size) => props.onStyle({ size })}
      />
      <Value
        label="Line spacing"
        icon="lineSpacing"
        step={0.05}
        value={props.look.lineHeight}
        range={lineHeights}
        onPreview={(lineHeight) => props.onPreview(lineHeight === undefined ? undefined : { lineHeight })}
        onChange={(lineHeight) => props.onStyle({ lineHeight })}
      />
      <Value
        label="Letter spacing"
        icon="letterSpacing"
        unit="%"
        even
        value={Math.round(props.look.tracking * 1000) / 10}
        range={{ min: trackings.min * 100, max: trackings.max * 100 }}
        onPreview={(tracking) => props.onPreview(tracking === undefined ? undefined : { tracking: tracking / 100 })}
        onChange={(tracking) => props.onStyle({ tracking: tracking / 100 })}
      />
      <For each={['bold', 'italic', 'underline', 'strike'] as const}>
        {(style) => (
          <button
            type="button"
            aria-label={letterNames[style].label}
            title={style === 'bold' && plainOnly() ? 'This font has no bold letters' : letterNames[style].label}
            disabled={style === 'bold' && plainOnly() && !has('bold')}
            aria-pressed={has(style) ? 'true' : 'false'}
            onMouseDown={keepFocus}
            onClick={() => props.onStyle({ [style]: !has(style) })}
          >
            <span class={styles.letter} data-style={style} aria-hidden="true">{letterNames[style].letter}</span>
          </button>
        )}
      </For>
      <For each={textAligns}>
        {(align) => (
          <button
            type="button"
            aria-label={aligns[align].label}
            title={aligns[align].label}
            aria-pressed={props.look.align === align ? 'true' : 'false'}
            onMouseDown={keepFocus}
            onClick={() => props.onStyle({ align })}
          >
            <SketchIcon name={aligns[align].icon} size={20} />
          </button>
        )}
      </For>
      <FloatingBarSeparator />
    </>
  );
}

function Value(props: {
  label: string;
  icon?: SketchIconName;
  unit?: string;
  value: number;
  step?: number;
  range: { min: number; max: number };
  /** Its steps are as large everywhere, rather than in proportion. */
  even?: boolean;
  onPreview: (value: number | undefined) => void;
  onChange: (value: number) => void;
}) {
  return (
    <span class={styles.number} title={props.label}>
      {props.icon && <SketchIcon name={props.icon} size={16} />}
      <ScrubNumber
        label={props.label}
        min={props.range.min}
        max={props.range.max}
        step={props.step}
        scale={props.even ? undefined : 'log'}
        unit={props.unit}
        value={props.value}
        onInput={(value) => props.onPreview(value)}
        onCancel={() => props.onPreview(undefined)}
        onChange={(value) => props.onChange(value)}
      />
    </span>
  );
}

/** A press of a button leaves the keyboard with the text, which on a tablet would close it otherwise. */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

const weightNames: Record<number, string> = {
  100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black'
};

const letterNames = {
  bold: { label: 'Bold', letter: 'B' },
  italic: { label: 'Italic', letter: 'I' },
  underline: { label: 'Underline', letter: 'U' },
  strike: { label: 'Strikethrough', letter: 'S' }
};

const aligns: Record<TextStyle['align'], { label: string; icon: SketchIconName }> = {
  left: { label: 'Align left', icon: 'alignLeft' },
  center: { label: 'Center', icon: 'alignCenter' },
  right: { label: 'Align right', icon: 'alignRight' }
};
