import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { createTwoLines } from './createTwoLines';
import { TwoLinesBar } from './TwoLinesBar';
import { lineMarks } from './lineMarks';

export const twoLinesMode = defineShapeMode({
  id: 'two-lines',
  create: (host) => createTwoLines({ active: host.takesHold, shapes: host.shapes, scale: host.latestScale, canEdit: host.canEdit }),
  start: { operator: 'twoLines.start', label: 'Place by two lines', title: 'Place by two lines', icon: 'twoLines', arranges: true },
  operators: (operator) => [
    operator({
      id: 'twoLines.start',
      label: 'Place by two lines',
      description: 'Has the next line drawn on the selected shapes come to where the one after it is drawn: they move, turn and grow with it.',
      when: (_mode, _params, { shapes }) => shapes.chosen().length > 0,
      run: (mode, _params, { shapes, chooseTool }) => {
        shapes.update({ kind: 'select' });
        chooseTool('shape');
        mode.start();
      }
    }),
    operator({
      id: 'twoLines.configure',
      label: 'Configure placing by two lines',
      description: 'Chooses whether shapes placed by two lines keep their size and are only moved and turned.',
      params: z.object({ keepsSize: z.boolean() }),
      run: (mode, { keepsSize }) => mode.setKeepsSize(keepsSize)
    }),
    operator({
      id: 'twoLines.back',
      label: 'Take back the first line',
      when: (mode) => mode.view() !== undefined,
      run: (mode) => mode.back()
    }),
    operator({
      id: 'twoLines.release',
      label: 'Leave the shapes where they are',
      when: (mode) => mode.view() !== undefined,
      run: (mode) => mode.release()
    })
  ],
  keys: { escape: 'twoLines.back' },
  marks: (mode) => (mode.view() ? lineMarks(mode.view()!) : []),
  holdsHandles: (mode) => mode.view(),
  hidesBar: (mode) => mode.view(),
  Bar: (props) => (
    <Show when={props.mode.view()}>
      {(view) => (
        <TwoLinesBar
          view={view()}
          area={props.area}
          onKeepsSize={(keepsSize) => props.dispatch('twoLines.configure', { keepsSize })}
          onDrop={() => props.dispatch('twoLines.release')}
        />
      )}
    </Show>
  )
});
