import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { createReshape } from './createReshape';
import { ReshapeControls } from './ReshapeControls';
import { reshapeMarks } from './reshapeMarks';
import { reshapeKinds } from './rubLines';

export const reshapeMode = defineShapeMode({
  id: 'reshape',
  create: (host) => createReshape({
    active: () => host.chosen('reshape'), shapes: host.shapes, hovered: host.hovered, toScreen: host.toScreen, scale: host.scale, canEdit: host.canEdit
  }),
  choice: {
    kind: 'reshape', operator: 'tool.chooseReshape', label: 'Reshape', icon: 'reshape', key: { letter: 'r' },
    title: 'Reshape: push, twirl, smooth or thicken the outline of a shape with a brush · R',
    description: 'Switches to the shape tool with its reshaping, which pushes, smooths and thickens the outline of the selected shape by hand.'
  },
  operators: (operator) => [
    operator({
      id: 'reshape.setKind',
      label: 'What the reshaping brush does',
      description: 'Has the brush of the reshaping push outlines along, twirl or pinch them around the press, smooth them, or make lines thicker or thinner where it rubs them.',
      params: z.object({ kind: z.enum(reshapeKinds) }),
      run: (mode, { kind }) => mode.setKind(kind)
    })
  ],
  marks: (mode) => (mode.view() ? reshapeMarks(mode.view()!) : []),
  holdsHandles: (mode) => mode.view(),
  Controls: (props) => (
    <Show when={props.mode.view()}>
      <ReshapeControls
        kind={props.mode.kind()}
        onKind={(kind) => props.dispatch('reshape.setKind', { kind })}
        reach={props.host.shapes.settings().reach}
        onReach={(reach) => props.dispatch('shape.configure', { reach })}
      />
    </Show>
  )
});
