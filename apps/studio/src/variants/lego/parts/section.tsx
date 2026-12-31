import { sectionKind } from '../board';
import { definePart } from './definition';

/**
 * The tile of the board that panels dropped on a column lie in; see `sections.ts`. The panels draw themselves over it, so
 * it shows nothing of its own but its name in a picture of a layout.
 */
export const sectionPart = definePart({
  kind: sectionKind,
  family: 'action',
  group: 'interface',
  section: 'Tools',
  label: 'Panels',
  grows: 'both',
  defaultSpan: { columns: 6, rows: 6 },
  needs: (_, f) => ({
    get name() {
      return f.mode === 'preview' ? 'Panels' : undefined;
    }
  }),
  View: (props: { name: string | undefined }) => <span>{props.name}</span>
});
