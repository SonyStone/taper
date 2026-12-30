import { Show } from 'solid-js';
import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';

/** Shows as long as the contents of a smart object are open: what is worked on, the way back, and how the drawing around shows. */
export function ContentsBar(props: {
  name: string;
  /** Whether the contents lie in the drawing around them; one that is stretched or in perspective is open upright, by itself. */
  inPlace: boolean;
  /** They are being put back into it. */
  closing: boolean;
  /** Whether that drawing is dimmed. */
  shaded: boolean;
  onShade: (on: boolean) => void;
  onBack: () => void;
}) {
  return (
    <NoticeBar label="Contents of the smart object">
      <span>
        <SketchIcon name="picture" size={18} />
      </span>
      <span>
        <span role="status">{props.closing ? 'Putting the contents back into the drawing…' : `Contents of “${props.name}”`}</span>
      </span>
      <Show when={props.inPlace && !props.closing}>
        <button
          aria-label="Dim the drawing around"
          title={props.shaded ? 'Show the drawing around as it is' : 'Dim the drawing around'}
          aria-pressed={props.shaded ? 'true' : 'false'}
          onClick={() => props.onShade(!props.shaded)}
        >
          <SketchIcon name="shade" size={20} />
        </button>
      </Show>
      <button class={floatingBarPrimary} title="Back to the drawing, where every copy of the object then looks like this" disabled={props.closing} onClick={() => props.onBack()}>
        Back
      </button>
    </NoticeBar>
  );
}
