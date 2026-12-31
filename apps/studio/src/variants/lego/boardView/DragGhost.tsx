import { createMemo, Show } from 'solid-js';
import { PickerScale } from '../../../shared/ui/createPickerPixels';
import { frameAt, type Panel, type Point } from '../board';
import gripStyle from '../FloatingGrip.module.css';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { BlockView } from '../PartsTray';
import { rectStyle } from './boardGeometry';
import type { Gesture } from './boardInteraction';
import { Plate } from './Plate';

/** Parts on their way to a plate. The silhouette and preview widgets stay fixed in local space; only the transform follows the pointer. */
export function DragGhost(props: {
  drag: Extract<Gesture, { type: 'part' }>;
  offset: Point;
  overDiscard: boolean;
}) {
  const grid = useGrid();
  const parts = createMemo(() => props.drag.parts);
  const floating = createMemo(() => props.drag.floating);
  const entry = createMemo(() => {
    const panel: Panel = { id: 'ghost', parts: parts(), at: { x: 0, y: 0 }, floating: floating() };
    return { panel, frame: frameAt(grid.pitch(), panel, panel.at) };
  });
  const rect = () => entry().frame.rect;
  const style = () => {
    const { point, grab } = props.drag;
    const x = props.offset.x + point.x - grab.x + rect().left;
    const y = props.offset.y + point.y - grab.y + rect().top;

    return {
      transform: 'translate3d(' + x + 'px,' + y + 'px,0)',
      width: rect().width + 'px',
      height: rect().height + 'px'
    };
  };

  return (
    <div class={styles.ghost} data-drag-ghost="" data-discard={props.overDiscard ? '' : undefined} style={style()}>
      <Plate entries={[entry()]} live={false} />
      <div style={{ position: 'absolute', left: -rect().left + 'px', top: -rect().top + 'px' }}>
        <Show when={entry().frame.grip}>
          {(grip) => (
            <div class={gripStyle.grip} style={{ ...rectStyle(grip()), 'pointer-events': 'none' }}>
              <span />
            </div>
          )}
        </Show>
        <div style={{ position: 'absolute', left: entry().frame.origin.x + 'px', top: entry().frame.origin.y + 'px' }}>
          <PickerScale value={() => 1}>
            <BlockView parts={entry().panel.parts} immediate />
          </PickerScale>
        </div>
      </div>
      <Show when={!entry().panel.parts.length && props.drag.scene.editing}>
        <span class={styles.emptyPanel}>Drop parts here</span>
      </Show>
    </div>
  );
}
