import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { createShapeGradient } from './createShapeGradient';
import { gradientMarks } from './gradientMarks';
import { ShapeGradientControls } from './ShapeGradientControls';

export const shapeGradientMode = defineShapeMode({
  id: 'shape-gradient',
  create: (host) => createShapeGradient({
    active: () => host.chosen('gradient') && !host.shapes.onStrokes(), shapes: host.shapes, colors: host.colors, hovered: host.hovered,
    scale: host.scale, canEdit: host.canEdit
  }),
  choice: {
    kind: 'gradient', operator: 'tool.chooseShapeGradient', label: 'Gradient', command: 'Gradient on a shape', icon: 'gradientHandles', key: { letter: 'g', shift: true },
    title: 'Gradient: drag over a shape to paint it with colors that run into each other · Shift+G',
    description: 'Switches to the shape tool with its gradients, which paint the selected shape with colors that run into each other.'
  },
  forStrokes: false,
  operators: (operator) => [
    operator({
      id: 'shapeGradient.setPart',
      label: 'Gradient on fill or line',
      description: 'Has the gradient tool of shapes work on the fill or on the line of a shape that has both.',
      params: z.object({ part: z.enum(['fill', 'line']) }),
      run: (mode, { part }) => mode.setPart(part)
    }),
    operator({
      id: 'shapeGradient.setKind',
      label: 'Give the shape a gradient',
      description: 'Paints the selected shape with a gradient from one side to the other, or from the middle outwards, or changes the one it has to that.',
      params: z.object({ kind: z.enum(['linear', 'radial']) }),
      when: (mode) => mode.works(),
      run: (mode, { kind }) => mode.setKind(kind)
    }),
    operator({
      id: 'shapeGradient.reverse',
      label: 'Reverse the gradient',
      when: (mode) => mode.kind() !== undefined,
      run: (mode) => mode.reverse()
    }),
    operator({
      id: 'shapeGradient.setStop',
      label: 'Set the color here',
      description: 'Gives the picked color of the gradient another color or opacity.',
      params: z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), alpha: z.number().min(0).max(1).optional() }),
      when: (mode) => mode.picked() !== undefined,
      run: (mode, patch) => mode.setStop(patch)
    }),
    operator({
      id: 'shapeGradient.delete',
      label: 'Delete the color here',
      when: (mode) => mode.canRemove(),
      run: (mode) => mode.remove()
    }),
    operator({
      id: 'shapeGradient.release',
      label: 'Let go of the color',
      when: (mode) => mode.picked() !== undefined,
      run: (mode) => mode.release()
    })
  ],
  keys: { escape: 'shapeGradient.release', delete: 'shapeGradient.delete' },
  marks: (mode) => (mode.view() ? gradientMarks(mode.view()!) : []),
  holdsHandles: (mode) => mode.works(),
  Controls: (props) => (
    <Show when={props.host.chosen('gradient')}>
      <ShapeGradientControls
        works={props.mode.works()}
        both={props.mode.both()}
        part={props.mode.part()}
        kind={props.mode.kind()}
        picked={props.mode.picked()}
        canRemove={props.mode.canRemove()}
        color={props.host.colors().foreground}
        onPart={(part) => props.dispatch('shapeGradient.setPart', { part })}
        onKind={(kind) => props.dispatch('shapeGradient.setKind', { kind })}
        onReverse={() => props.dispatch('shapeGradient.reverse')}
        onStop={(patch) => props.dispatch('shapeGradient.setStop', patch)}
        onPreview={(alpha) => void (alpha === undefined ? props.mode.revert() : props.mode.setStop({ alpha }, false))}
        onRemove={() => props.dispatch('shapeGradient.delete')}
      />
    </Show>
  )
});
