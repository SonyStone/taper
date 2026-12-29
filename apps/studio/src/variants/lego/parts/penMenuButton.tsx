import { path } from '../../../features/properties';
import { SketchIcon, type SketchIconName } from '../../../shared/ui/SketchIcon';
import { createPartHold } from '../boardView/createPartHold';
import type { LegoServices } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { actionParts } from './actions';
import { definePart } from './definition';

/**
 * A button for the free hand that calls the pen menu to where the pen last was, for pens without a side button. Held
 * while the pen draws, it erases with the brush in use, as the clear color does. It shows the tool in use over the
 * color it paints with.
 */
export const penMenuPart = definePart({
  kind: 'action:pen-menu',
  family: 'action',
  group: 'interface',
  section: 'Tools',
  label: 'Pen menu',
  defaultSpan: { columns: 1, rows: 2 },
  needs: (s, f) => {
    const color = s.properties.bind(path.color.value);
    return {
      get icon(): SketchIconName {
        const kind = `action:${s.tools.current()}`;
        return actionParts.find((part) => part.kind === kind)?.icon ?? 'brush';
      },
      get color() {
        return color.read();
      },
      /** The brush paints with the clear color, shown in place of `color`. */
      get clear() {
        return s.tools.paintsClear();
      },
      get open() {
        return s.workspace.penPoint() !== undefined;
      },
      get disabled() {
        return !s.operators.canRun('studio.togglePenMenu');
      },
      onToggle: f.command(() => s.operators.dispatch('studio.togglePenMenu', undefined, { source: 'part' })),
      borrow: (drawing?: PointerEvent) => (f.mode === 'live' ? s.workspace.borrowTool(drawing) : undefined),
      onHold: f.command(() => s.operators.dispatch('color.setClear', { on: true }, { source: 'part' }))
    };
  },
  View: PenMenuButton
});

function PenMenuButton(props: {
  icon: SketchIconName;
  color: string;
  clear: boolean;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  borrow: LegoServices['workspace']['borrowTool'];
  onHold: () => void;
}) {
  const hold = createPartHold((drawing) => props.borrow(drawing), () => props.onHold());

  return (
    <button
      type="button"
      class={styles.penAnchor}
      data-pen-button
      data-keeps-panel
      aria-label="Pen menu"
      aria-expanded={props.open ? 'true' : 'false'}
      title="Pen menu; hold it to erase with the brush"
      disabled={props.disabled}
      onPointerDown={hold}
      onClick={() => props.onToggle()}
    >
      <SketchIcon name={props.icon} size={20} />
      <span
        class={[styles.penAnchorColor, props.clear && styles.clearColor]}
        style={{ background: props.clear ? undefined : props.color }}
      />
    </button>
  );
}
