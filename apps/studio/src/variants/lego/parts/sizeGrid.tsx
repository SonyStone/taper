import type { Brush } from '@taperpaint/core/brush';
import { maxBrushSize } from '../../../features/brush-library';
import { BrushSizeGrid } from '../../../features/brush-size';
import styles from '../LegoStudio.module.css';
import { definePart } from './definition';

/** The brush size out of a grid of ready sizes, which a hovering pen or a press opens beside the button. */
export const sizeGridPart = definePart({
  kind: 'value:size-grid',
  family: 'value',
  group: 'brush-values',
  section: 'Values',
  label: 'Size grid',
  icon: 'sizes',
  needs: (s, f) => {
    const update = f.command((size: number) => s.operators.dispatch('brush.update', { size }, { source: 'part' }));
    return {
      get brush(): Brush {
        return s.tools.brush();
      },
      get disabled() {
        return f.mode !== 'live' || !s.tools.sizable();
      },
      onSize: update
    };
  },
  View: (props) => {
    let tile: HTMLElement | undefined;
    return (
      <div ref={(element) => (tile = element)} class={styles.sizeGridPart}>
        <BrushSizeGrid
          mount={() => tile?.closest(`.${styles.editor}`) ?? undefined}
          panelClass={styles.sizeGridPanel}
          size={props.brush.size}
          max={maxBrushSize(props.brush)}
          disabled={props.disabled}
          onPreview={(size) => props.onSize(size)}
          onPick={(size) => props.onSize(size)}
        />
      </div>
    );
  }
});
