import { For } from 'solid-js';
import { FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { lineHeights, textAligns, textFonts, textSizes, type TextStyle } from './createText';
import type { TextFont } from './typefaces';
import styles from './Text.module.css';

/** How text looks, as buttons and fields of a floating bar: of the text being written, or the selected or the next one. */
export function TextControls(props: {
  look: TextStyle;
  /** The fonts are loaded. */
  ready: boolean;
  onStyle: (style: Partial<TextStyle>) => void;
  /** Receives a style while it is dragged, and nothing once it is dropped. */
  onPreview: (style: Partial<TextStyle> | undefined) => void;
}) {
  return (
    <>
      <select
        class={styles.font}
        aria-label="Font"
        title="Font"
        disabled={!props.ready}
        value={props.look.font}
        onChange={(event) => props.onStyle({ font: event.currentTarget.value as TextFont })}
      >
        <For each={textFonts}>
          {(font) => <option value={font} selected={props.look.font === font}>{fontNames[font]}</option>}
        </For>
      </select>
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
      <For each={['bold', 'italic', 'underline', 'strike'] as const}>
        {(style) => (
          <button
            type="button"
            aria-label={letterNames[style].label}
            title={letterNames[style].label}
            aria-pressed={props.look[style] ? 'true' : 'false'}
            onMouseDown={keepFocus}
            onClick={() => props.onStyle({ [style]: !props.look[style] })}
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
        scale="log"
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

const fontNames: Record<TextFont, string> = { sans: 'Sans', serif: 'Serif', mono: 'Mono' };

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
