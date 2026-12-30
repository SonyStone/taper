import type { ViewSize } from '@taperpaint/core/camera';
import { For, Show } from 'solid-js';
import { FloatingBar, floatingBarPrimary, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { maxWarpCells } from '../transform';
import type { BendView } from './createBend';
import styles from './BendBar.module.css';

/** The bar while a grid bends shapes, in place of that of the shape tool: how fine it is, and whether to keep the shapes so. */
export function BendBar(props: {
  ref?: (element: HTMLDivElement) => void;
  view: BendView;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onGrid: (cells: number) => void;
  onKeep: () => void;
  onDrop: () => void;
}) {
  return (
    <FloatingBar ref={props.ref} label="Bend shapes" placement={placeAtBottom(props.area)}>
      <span class={styles.label}>Grid</span>
      <For each={grids}>
        {(cells) => (
          <button
            type="button"
            class={styles.grid}
            aria-label={`Grid ${cells}×${cells}`}
            title="A finer grid bends less of the shapes at a time"
            aria-pressed={props.view.cells === cells ? 'true' : 'false'}
            onClick={() => props.onGrid(cells)}
          >
            {cells}×{cells}
          </button>
        )}
      </For>
      <Show when={props.view.letters}>
        <span class={styles.note} role="status">Letters become paths</span>
      </Show>
      <FloatingBarSeparator />
      <button type="button" aria-label="Leave the shapes as they were" title="Leave the shapes as they were · Esc" onClick={() => props.onDrop()}>
        <SketchIcon name="close" size={20} />
      </button>
      <button type="button" class={floatingBarPrimary} aria-label="Keep the bend" title="Keep the bend · Enter, or a tap beside the grid" onClick={() => props.onKeep()}>
        <SketchIcon name="check" size={20} />
      </button>
    </FloatingBar>
  );
}

const grids = Array.from({ length: maxWarpCells }, (_, index) => index + 1);
