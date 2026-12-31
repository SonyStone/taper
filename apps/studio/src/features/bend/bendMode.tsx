import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { maxWarpCells, warpMarks } from '../transform';
import { BendBar } from './BendBar';
import { createBend } from './createBend';

export const bendMode = defineShapeMode({
  id: 'bend',
  create: (host) => createBend({ active: host.takesHold, shapes: host.shapes, scale: host.latestScale, canEdit: host.canEdit }),
  start: { operator: 'bend.start', label: 'Bend', title: 'Bend the selected shapes together by a grid of points', icon: 'warp' },
  // Strokes would have to be painted again and again.
  forStrokes: false,
  operators: (operator) => [
    operator({
      id: 'bend.start',
      label: 'Bend shapes',
      description: 'Shows a grid over the selected shapes, whose points bend them, until bend.finish keeps that or bend.release drops it. Boxes and letters become paths.',
      when: (_mode, _params, { shapes }) => shapes.chosen().some(({ stroke }) => !stroke?.brush),
      run: (mode, _params, { shapes, chooseTool }) => {
        shapes.update({ kind: 'select' });
        chooseTool('shape');
        return mode.start();
      }
    }),
    operator({
      id: 'bend.setGrid',
      label: 'Set the grid that bends shapes',
      description: 'Puts the grid on so many patches per side, which keeps its shape. In a finer one a point bends less of the shapes.',
      params: z.object({ cells: z.number().int().min(1).max(maxWarpCells) }),
      when: (mode) => mode.view() !== undefined,
      run: (mode, { cells }) => mode.setGrid(cells)
    }),
    operator({
      id: 'bend.finish',
      label: 'Keep the bend',
      description: 'Puts the shapes into the drawing as the grid bends them.',
      when: (mode) => mode.view() !== undefined,
      run: async (mode) => { await mode.finish(); }
    }),
    operator({
      id: 'bend.release',
      label: 'Drop the bend',
      when: (mode) => mode.view() !== undefined,
      run: (mode) => mode.release()
    })
  ],
  keys: { enter: 'bend.finish', escape: 'bend.release' },
  marks: (mode) => (mode.view() ? warpMarks(mode.view()!.warp) : []),
  holdsHandles: (mode) => mode.view(),
  hidesBar: (mode) => mode.view(),
  Bar: (props) => (
    <Show when={props.mode.view()}>
      {(view) => (
        <BendBar
          view={view()}
          area={props.area}
          onGrid={(cells) => props.dispatch('bend.setGrid', { cells })}
          onKeep={() => props.dispatch('bend.finish')}
          onDrop={() => props.dispatch('bend.release')}
        />
      )}
    </Show>
  )
});
