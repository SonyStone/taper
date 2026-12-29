import { For } from 'solid-js';
import { Flyout, FlyoutItem } from '../../shared/ui/Flyout';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { reaches } from '../shapes';
import styles from './ReshapeControls.module.css';
import { reshapeKinds, type ReshapeKind } from './rubLines';

/** The reshaping part of the bar of shapes: what the brush does, and how large it is. */
export function ReshapeControls(props: { kind: ReshapeKind; reach: number; onKind: (kind: ReshapeKind) => void; onReach: (reach: number) => void }) {
  return (
    <>
      <Flyout label="What the brush does" title={kinds[props.kind].title} pressed face={<SketchIcon name={kinds[props.kind].icon} size={20} />}>
        {(close) => (
          <For each={reshapeKinds}>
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
      <span class={styles.reach} title="Size of the brush: how far around the press the outline changes">
        <SketchIcon name="reach" size={18} />
        <ScrubNumber label="Size of the brush" min={reaches.min} max={reaches.max} scale="log" unit="px" value={props.reach} onChange={(reach) => props.onReach(reach)} />
      </span>
    </>
  );
}

const kinds: Record<ReshapeKind, { label: string; title: string; icon: SketchIconName }> = {
  push: { label: 'Push', title: 'Push the outline along · with Shift smooth it', icon: 'reshape' },
  twirl: { label: 'Twirl', title: 'Twirl: press and drag to a side to turn the outline that way · with Shift smooth it', icon: 'twirl' },
  pinch: { label: 'Pinch', title: 'Pinch: press and drag to the left to draw the outline together, to the right to blow it up · with Shift smooth it', icon: 'pinch' },
  smooth: { label: 'Smooth', title: 'Smooth the outline: rub over dents and corners', icon: 'smoothing' },
  widen: { label: 'Thicken the line', title: 'Thicken the line where it is rubbed · with Shift thin it', icon: 'lineThicker' },
  thin: { label: 'Thin the line', title: 'Thin the line where it is rubbed · with Shift thicken it', icon: 'lineThinner' }
};
