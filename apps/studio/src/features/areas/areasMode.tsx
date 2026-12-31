import { Show } from 'solid-js';
import { defineShapeMode } from '../shapes';
import { areaMarks } from './areaMarks';
import { AreasControls } from './AreasControls';
import { createAreas } from './createAreas';
import { createDivider } from './createDivider';

export const areasMode = defineShapeMode({
  id: 'areas',
  create: (host) => createAreas({
    active: () => host.chosen('areas') && !host.shapes.onStrokes(), shapes: host.shapes,
    layers: () => host.layers().filter(({ strokes }) => !strokes), activeLayer: host.activeLayer, color: () => host.colors().foreground,
    hovered: host.hovered, scale: host.scale, canEdit: host.canEdit, commit: host.commit, divide: createDivider(), onError: host.onError
  }),
  choice: {
    kind: 'areas', operator: 'tool.chooseAreas', label: 'Areas', icon: 'areas', key: { letter: 'k' },
    title: 'Areas: fill what lies between lines, and join or cut parts of shapes · K',
    description: 'Switches to the shape tool with its areas, which fills what lies between lines and joins or cuts parts of shapes.'
  },
  forStrokes: false,
  marks: (mode) => (mode.view() ? areaMarks(mode.view()!) : []),
  holdsHandles: (mode) => mode.view(),
  hidesPaint: (mode) => mode.view(),
  Controls: (props) => (
    <Show when={props.mode.view()}>
      <AreasControls
        use={props.host.shapes.settings().areas}
        gap={props.host.shapes.settings().gap}
        onUse={(areas) => props.dispatch('shape.configure', { areas })}
        onGap={(gap) => props.dispatch('shape.configure', { gap })}
      />
    </Show>
  )
});
