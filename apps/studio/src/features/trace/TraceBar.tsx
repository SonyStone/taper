import type { ViewSize } from '@taperpaint/core/camera';
import { For } from 'solid-js';
import { FloatingBar, floatingBarPrimary, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import type { TraceLook, TraceView } from './createTrace';
import styles from './TraceBar.module.css';

/** The bar while shapes show in place of the picture they are made of: what is made of it, how finely, and whether to keep it. */
export function TraceBar(props: {
  view: TraceView;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onLook: (patch: Partial<TraceLook>) => void;
  /** Receives the amount while it is dragged. */
  onPreview: (patch: Partial<TraceLook>) => void;
  onKeep: () => void;
  onDrop: () => void;
}) {
  const amount = () => amounts[props.view.kind];
  return (
    <FloatingBar label="Turn into shapes" placement={placeAtBottom(props.area)}>
      <For each={kinds}>
        {({ kind, label, title, icon }) => (
          <button type="button" aria-label={label} title={title} aria-pressed={props.view.kind === kind ? 'true' : 'false'} onClick={() => props.onLook({ kind })}>
            <SketchIcon name={icon} size={20} />
          </button>
        )}
      </For>
      <span class={styles.amount} title={amount().title}>
        {amount().label}
        <ScrubNumber
          label={amount().label} min={amount().min} max={100} unit="%" value={props.view[amount().key]}
          onInput={(value) => props.onPreview({ [amount().key]: value })} onChange={(value) => props.onLook({ [amount().key]: value })}
        />
      </span>
      <span class={styles.note} role="status">{noteOf(props.view)}</span>
      <FloatingBarSeparator />
      <button type="button" aria-label="Drop the shapes" title="Drop the shapes · Esc" onClick={() => props.onDrop()}>
        <SketchIcon name="close" size={20} />
      </button>
      <button
        type="button" class={floatingBarPrimary} aria-label="Keep the shapes" title="Keep the shapes on a layer of their own · Enter"
        disabled={props.view.busy || !props.view.count} onClick={() => props.onKeep()}
      >
        <SketchIcon name="check" size={20} />
      </button>
    </FloatingBar>
  );
}

const kinds: readonly { kind: TraceLook['kind']; label: string; title: string; icon: SketchIconName }[] = [
  { kind: 'areas', label: 'Areas of color', title: 'Areas of color: for pictures and paintings', icon: 'fill' },
  { kind: 'lines', label: 'Lines', title: 'Lines: for ink and pencil, each a line whose course and width can be changed', icon: 'pencil' }
];

const amounts = {
  areas: { key: 'detail', label: 'Detail', title: 'How much of the picture stays: more makes more and smaller shapes', min: 0 },
  lines: { key: 'darkness', label: 'Darkness', title: 'What counts as a line: more takes in lighter ones', min: 1 }
} as const;

function noteOf({ busy, count, problem }: TraceView) {
  return busy ? 'Working…' : problem ? problems[problem] : `${count === 1 ? '1 shape' : `${count} shapes`} · press the canvas to compare`;
}

const problems = { none: 'Nothing is as dark', many: 'Too many shapes for a layer' };
