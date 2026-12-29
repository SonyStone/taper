import { For } from 'solid-js';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { areaUses, maxGap, type AreaUse } from '../shapes';
import styles from './AreasControls.module.css';

/** The areas' part of the bar of shapes: what becomes of an area, and how far apart lines may end around it. */
export function AreasControls(props: { use: AreaUse; gap: number; onUse: (use: AreaUse) => void; onGap: (gap: number) => void }) {
  return (
    <>
      <For each={areaUses}>
        {(use) => (
          <button type="button" aria-label={uses[use].label} title={uses[use].title} aria-pressed={props.use === use ? 'true' : 'false'} onClick={() => props.onUse(use)}>
            <SketchIcon name={uses[use].icon} size={20} />
          </button>
        )}
      </For>
      <span class={styles.gap} title="Close gaps: how far apart lines may end around an area">
        <SketchIcon name="gap" size={16} />
        <ScrubNumber label="Close gaps" min={0} max={maxGap} rate={0.25} unit="px" value={props.gap} onChange={(gap) => props.onGap(gap)} />
      </span>
    </>
  );
}

const uses: Record<AreaUse, { label: string; title: string; icon: SketchIconName }> = {
  fill: { label: 'Fill areas', title: 'Fill: tap an area between lines, or sweep over several', icon: 'fill' },
  join: { label: 'Join areas', title: 'Join: sweep over parts of shapes to make them one', icon: 'shapesUnite' },
  cut: { label: 'Cut areas away', title: 'Cut: sweep over parts of shapes to take them away', icon: 'cut' }
};
