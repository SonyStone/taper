import { Match, Show, Switch } from 'solid-js';
import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';

/**
 * A notice over the canvas that the active layer cannot be painted on, with a button to show what hides it,
 * and one to close the notice: the layer is hidden, or `hiddenFolder` is, or the active node is a `folder` or an
 * `adjustment`, which offer no button to show. A layer that holds `shapes` or `strokes`, or a
 * `smartObject`, offers to become one of plain pixels, and the latter to open its contents.
 */
export function HiddenLayerNotice(props: {
  /** The active layer's or folder's name. */
  name: string;
  /** The active node is a folder. */
  folder?: boolean;
  /** The active node is an adjustment. */
  adjustment?: boolean;
  /** The active layer shows and holds shapes. */
  shapes?: boolean;
  /** The active layer shows and is a smart object. */
  smartObject?: boolean;
  /** The active layer shows and holds strokes, and the tool does not paint any. */
  strokes?: boolean;
  /** The name of the hidden folder the layer is in. */
  hiddenFolder?: string;
  onShow: () => void;
  /** Opens the contents of the smart object. */
  onEditContents: () => void;
  /** Turns the layer's shapes or picture into pixels. */
  onRasterize: () => void;
  onDismiss: () => void;
}) {
  return (
    <NoticeBar
      label={
        props.folder ? 'Folder selected' : props.adjustment ? 'Adjustment selected' : props.shapes ? 'Shapes selected' : props.smartObject ? 'Smart object selected' : props.strokes ? 'Strokes selected' : 'Hidden layer'
      }
    >
      <span>
        <SketchIcon name={props.folder ? 'layers' : props.adjustment ? 'sliders' : props.shapes ? 'shapes' : props.smartObject ? 'picture' : props.strokes ? 'strokes' : 'hidden'} size={18} />
      </span>
      <Switch fallback={<span role="status">“{props.name}” is hidden, so it cannot be painted on.</span>}>
        <Match when={props.folder}>
          <span role="status">“{props.name}” is a folder: select a layer in it to paint.</span>
        </Match>
        <Match when={props.adjustment}>
          <span role="status">“{props.name}” is an adjustment: paint on its mask, or select a layer with pixels.</span>
        </Match>
        <Match when={props.shapes}>
          <span role="status">“{props.name}” holds shapes. Turn them into pixels to paint here, or use another layer.</span>
        </Match>
        <Match when={props.smartObject}>
          <span role="status">“{props.name}” is a smart object. Paint on its contents, or turn it into pixels.</span>
        </Match>
        <Match when={props.strokes}>
          <span role="status">“{props.name}” holds strokes, which only brushes paint. Turn them into pixels to fill here, or use another layer.</span>
        </Match>
        <Match when={props.hiddenFolder}>
          {(folder) => (
            <span role="status">
              “{props.name}” is in the hidden folder “{folder()}”, so it cannot be painted on.
            </span>
          )}
        </Match>
      </Switch>
      <Show when={props.smartObject}>
        <button class={floatingBarPrimary} onClick={() => props.onEditContents()}>
          Edit contents
        </button>
      </Show>
      <Show when={props.shapes || props.smartObject || props.strokes}>
        <button class={props.smartObject ? undefined : floatingBarPrimary} onClick={() => props.onRasterize()}>
          Turn into pixels
        </button>
      </Show>
      <Show when={!props.folder && !props.adjustment && !props.shapes && !props.smartObject && !props.strokes}>
        <button class={floatingBarPrimary} onClick={() => props.onShow()}>
          {props.hiddenFolder ? 'Show folder' : 'Show layer'}
        </button>
      </Show>
      <button aria-label="Close" onClick={() => props.onDismiss()}>
        <SketchIcon name="close" size={20} />
      </button>
    </NoticeBar>
  );
}
