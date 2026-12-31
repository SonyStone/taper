import { Show } from 'solid-js';
import { z } from 'zod';
import { defineShapeMode } from '../shapes';
import { createParallel } from './createParallel';
import { ParallelBar } from './ParallelBar';

export const parallelMode = defineShapeMode({
  id: 'parallel',
  create: (host) => createParallel({ active: host.takesHold, shapes: host.shapes, colors: host.colors, scale: host.latestScale }),
  start: {
    operator: 'parallel.start', label: 'Parallel outline',
    title: 'Parallel outline: a line around the shape, inside of it or beside a line', icon: 'parallel'
  },
  operators: (operator) => [
    operator({
      id: 'parallel.start',
      label: 'Parallel outline',
      description: 'Shows an outline beside the selected shapes, which parallel.configure moves, until parallel.finish keeps it or parallel.release drops it.',
      when: (_mode, _params, { shapes }) => shapes.chosen().length > 0,
      run: (mode, _params, { shapes, chooseTool }) => {
        // Shapes are what it is about, wherever they were chosen.
        shapes.update({ kind: 'select' });
        chooseTool('shape');
        return mode.start();
      }
    }),
    operator({
      id: 'parallel.configure',
      label: 'Configure the parallel outline',
      description: 'Sets how far the outline that shows is from the shapes, in pixels, less than nothing being inwards or the right side of a line; whether its corners stay pointed; and whether it goes all around open lines.',
      params: z.object({ distance: z.number().min(-5000).max(5000), pointed: z.boolean(), around: z.boolean() }).partial(),
      when: (mode) => mode.view() !== undefined,
      run: (mode, patch) => mode.update(patch)
    }),
    operator({
      id: 'parallel.finish',
      label: 'Keep the parallel outline',
      description: 'Puts the outline that shows beside the shapes on their layer, as a path of its own.',
      when: (mode) => mode.view() !== undefined && mode.view()!.problem === undefined,
      run: async (mode) => { await mode.finish(); }
    }),
    operator({
      id: 'parallel.release',
      label: 'Drop the parallel outline',
      when: (mode) => mode.view() !== undefined,
      run: (mode) => mode.release()
    })
  ],
  keys: { enter: 'parallel.finish', escape: 'parallel.release' },
  hidesBar: (mode) => mode.view(),
  Bar: (props) => (
    <Show when={props.mode.view()}>
      {(view) => (
        <ParallelBar
          view={view()}
          area={props.area}
          onDistance={(distance) => props.mode.update({ distance })}
          onPointed={(pointed) => props.dispatch('parallel.configure', { pointed })}
          onAround={(around) => props.dispatch('parallel.configure', { around })}
          onKeep={() => props.dispatch('parallel.finish')}
          onDrop={() => props.dispatch('parallel.release')}
        />
      )}
    </Show>
  )
});
