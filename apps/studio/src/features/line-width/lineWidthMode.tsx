import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { createLineWidth, maxShare } from './createLineWidth';
import { LineWidthControls } from './LineWidthControls';
import { widthMarks } from './widthMarks';

export const lineWidthMode = defineShapeMode({
  id: 'line-width',
  create: (host) => createLineWidth({
    active: () => host.chosen('width'), shapes: host.shapes, hovered: host.hovered, scale: host.scale, canEdit: host.canEdit
  }),
  choice: {
    kind: 'width', operator: 'tool.chooseWidths', label: 'Line widths', icon: 'widthLine', key: { letter: 'w', shift: true },
    title: 'Line widths: drag away from the line to make it wider there · Shift+W',
    description: 'Switches to the shape tool with its line widths, which make the line of the selected shape wider and thinner on its way.'
  },
  operators: (operator) => [
    operator({
      id: 'width.setOneSided',
      label: 'One side only',
      description: 'Has a drag of a line width change only the side it is on.',
      params: z.object({ on: z.boolean() }),
      run: (mode, { on }) => mode.setOneSided(on)
    }),
    operator({
      id: 'width.shape',
      label: 'Shape the line',
      description: 'Brings the selected line to a point at its ends, or makes it as wide all along.',
      params: z.object({ taper: z.boolean() }),
      when: (mode) => mode.works(),
      run: (mode, { taper }) => mode.shape(taper)
    }),
    operator({
      id: 'width.set',
      label: 'Set the width here',
      description: 'Makes the line at the picked place this share of its width.',
      params: z.object({ share: z.number().min(0).max(maxShare) }),
      when: (mode) => mode.picked() !== undefined,
      run: (mode, { share }) => mode.setWidth(share)
    }),
    operator({
      id: 'width.delete',
      label: 'Delete the width here',
      when: (mode) => mode.picked() !== undefined,
      run: (mode) => mode.remove()
    }),
    operator({
      id: 'width.release',
      label: 'Let go of the width',
      when: (mode) => mode.picked() !== undefined,
      run: (mode) => mode.release()
    })
  ],
  keys: { escape: 'width.release', delete: 'width.delete' },
  marks: (mode) => (mode.view() ? widthMarks(mode.view()!) : []),
  holdsHandles: (mode) => mode.works(),
  Controls: (props) => (
    <Show when={props.host.chosen('width')}>
      <LineWidthControls
        works={props.mode.works()}
        varies={props.mode.varies()}
        oneSided={props.mode.oneSided()}
        picked={props.mode.picked()}
        onOneSided={(on) => props.dispatch('width.setOneSided', { on })}
        onTaper={() => props.dispatch('width.shape', { taper: true })}
        onEven={() => props.dispatch('width.shape', { taper: false })}
        onWidth={(share) => props.dispatch('width.set', { share })}
        onPreview={(share) => void (share === undefined ? props.mode.revert() : props.mode.setWidth(share, false))}
        onRemove={() => props.dispatch('width.delete')}
      />
    </Show>
  )
});
