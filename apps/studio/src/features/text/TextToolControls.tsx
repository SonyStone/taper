import { Show } from 'solid-js';
import type { Fonts } from '../fonts';
import type { Shapes } from '../shapes';
import type { Text, textView } from './createText';
import { TextControls } from './TextControls';
import { TextLineControls } from './TextLineControls';
import { isText } from './writtenText';

/** What the bar of shapes has for text: how it stands on a line, and how it looks, where there is text to choose that for. */
export function TextToolControls(props: {
  text: Pick<Text, (typeof textView)[number]>;
  fonts: Fonts;
  shapes: Pick<Shapes, 'selected' | 'chosen'>;
  /** The text tool is active. */
  active: boolean;
  dispatch: (operator: string, params?: unknown) => void;
}) {
  const writing = () => props.text.view();
  return (
    <>
      <Show when={writing() || props.active || props.text.line() || props.text.lineOffer() === 'put'}>
        <TextLineControls
          line={props.text.line()}
          offer={props.text.lineOffer()}
          onTake={() => props.dispatch('text.takeLine')}
          onLine={(patch) => props.dispatch('text.setLine', patch)}
          onPreview={(patch) => props.text.setLine(patch, false)}
          onLeave={() => props.dispatch('text.leaveLine')}
        />
      </Show>
      <Show when={writing() || isText(props.shapes.selected()) || (props.active && !props.shapes.chosen().length)}>
        <TextControls
          look={props.text.look()}
          fonts={props.fonts}
          ready={props.text.ready()}
          awaited={props.text.awaited()}
          onStyle={(style) => props.dispatch('text.configure', style)}
          onPreview={(style) => props.text.style(style, false)}
          onSelectAll={writing()?.shape.geometry.text ? props.text.editor.selectAll : undefined}
          onFontsClosed={() => props.text.editor.focus()}
        />
      </Show>
    </>
  );
}
