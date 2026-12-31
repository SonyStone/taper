import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { createPencil } from './createPencil';
import { PencilControls } from './PencilControls';
import { pencilMarks } from './pencilMarks';

export const pencilMode = defineShapeMode({
  id: 'pencil',
  create: (host) => createPencil({
    active: () => host.chosen('pencil'), shapes: host.shapes, layers: host.layers, activeLayer: host.activeLayer, hovered: host.hovered,
    scale: host.scale, canEdit: host.canEdit
  }),
  choice: {
    kind: 'pencil', operator: 'tool.choosePencil', label: 'Pencil', icon: 'pencil', key: { letter: 'n' },
    title: 'Pencil: draw a line by hand, which becomes a clean one · N',
    description: 'Switches to the shape tool with its pencil, which makes clean paths of lines drawn by hand and cuts lines where they cross.'
  },
  operators: (operator) => [
    operator({
      id: 'pencil.setCuts',
      label: 'Cut lines',
      description: 'Has a sweep of the pencil take away the pieces of lines it goes over, each as far as the next crossing.',
      params: z.object({ on: z.boolean() }),
      run: (mode, { on }) => mode.setCuts(on)
    })
  ],
  marks: (mode) => (mode.view() ? pencilMarks(mode.view()!) : []),
  holdsHandles: (mode) => mode.view(),
  Controls: (props) => (
    <Show when={props.mode.view()}>
      <PencilControls
        cuts={props.mode.cuts()}
        smoothing={props.host.shapes.settings().smoothing}
        pressure={props.host.shapes.settings().pressure}
        onPressure={(pressure) => props.dispatch('shape.configure', { pressure })}
        onCuts={(on) => props.dispatch('pencil.setCuts', { on })}
        onSmoothing={(smoothing) => props.dispatch('shape.configure', { smoothing })}
      />
    </Show>
  )
});
