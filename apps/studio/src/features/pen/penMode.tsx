import { cornerKinds } from '@taperpaint/core/vectorCorners';
import { Show } from 'solid-js';
import { z } from 'zod';
import { floatingBarPrimary } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { defineShapeMode } from '../shapes';
import { createPen } from './createPen';
import { CleanBar, PenBar } from './PenBar';
import { penMarks } from './penMarks';

export const penMode = defineShapeMode({
  id: 'pen',
  pointer: 'pen',
  create: (host) => createPen({
    active: () => host.chosen('pen'), shapes: host.shapes, hovered: host.hovered, toScreen: host.toScreen, toDocument: host.toDocument,
    scale: host.scale, comb: () => host.shapes.settings().comb, canEdit: host.canEdit
  }),
  choice: {
    kind: 'pen', operator: 'tool.choosePen', label: 'Pen', icon: 'penCurve', key: { letter: 'p' },
    title: 'Pen: draw point by point, or change the points of the selected shape · P',
    description: 'Switches to the shape tool with its pen, which draws paths and changes the points of the selected shape.'
  },
  operators: (operator) => [
    operator({
      id: 'pen.setKind',
      label: 'Set the kind of points',
      description: 'Makes the picked points sharp corners, corners with handles or smooth.',
      params: z.object({ kind: z.enum(['sharp', 'corner', 'smooth']) }),
      when: (mode) => mode.picked() !== undefined,
      run: (mode, { kind }) => mode.setKind(kind)
    }),
    operator({
      id: 'pen.setSlides',
      label: 'Slide points along the line',
      description: 'Has a drag of a point move it along the line, which keeps its shape.',
      params: z.object({ on: z.boolean() }),
      run: (mode, { on }) => mode.setSlides(on)
    }),
    operator({
      id: 'pen.setCorner',
      label: 'Round corners',
      description: 'Rounds or cuts the picked bends of a path; the points stay, and a radius of 0 brings the corner back.',
      params: z.object({ radius: z.number().min(0).max(1_000_000), kind: z.enum(cornerKinds) }).partial(),
      when: (mode) => mode.picked()?.corner !== undefined,
      run: (mode, patch) => mode.corner(patch)
    }),
    operator({
      id: 'pen.delete',
      label: 'Delete points',
      description: 'Takes the picked points or handles away; the line keeps its shape as far as it can.',
      when: (mode) => !!mode.view()?.picks.length,
      run: (mode) => mode.remove()
    }),
    operator({
      id: 'pen.clean',
      label: 'Clean up points',
      description: 'Shows the line without points it can do without, between the picked ones or all along it, until pen.finish keeps that or pen.release drops it.',
      when: (mode) => mode.picked() !== undefined,
      run: (mode) => mode.clean()
    }),
    operator({
      id: 'pen.setCleanBrush',
      label: 'Clean with a brush',
      description: 'While points are cleaned, has only those go that the pen passes.',
      params: z.object({ on: z.boolean() }),
      when: (mode) => mode.cleaning() !== undefined,
      run: (mode, { on }) => mode.setCleanBrush(on)
    }),
    operator({
      id: 'pen.finish',
      label: 'End the line',
      description: 'Ends the line the pen draws where it is, or keeps the cleaned points.',
      when: (mode) => mode.drawing() || mode.cleaning() !== undefined,
      run: (mode) => mode.finish()
    }),
    operator({
      id: 'pen.release',
      label: 'Let go of points',
      description: 'Ends the line the pen draws, brings cleaned points back, or lets go of the picked points.',
      when: (mode) => mode.drawing() || mode.cleaning() !== undefined || !!mode.view()?.picks.length,
      run: (mode) => mode.release()
    })
  ],
  keys: { enter: 'pen.finish', escape: 'pen.release', delete: 'pen.delete' },
  marks: (mode, scale) => (mode.view() ? penMarks(mode.view()!, scale()) : []),
  holdsHandles: (mode) => mode.works(),
  atHand: (mode) => (mode.works() ? mode.atHand() : undefined),
  picksSeveral: (mode) => mode.works() && !mode.drawing(),
  Controls: (props) => (
    <Show when={props.mode.drawing()}>
      <button
        type="button"
        class={floatingBarPrimary}
        aria-label="End the line"
        title="End the line here · Enter"
        onClick={() => props.dispatch('pen.finish')}
      >
        <SketchIcon name="check" size={20} />
      </button>
    </Show>
  ),
  Overlay: (props) => (
    <>
      <Show when={props.mode.picked()}>
        {(picked) => (
          <PenBar
            picked={picked()}
            slides={props.mode.slides()}
            comb={props.host.shapes.settings().comb}
            toScreen={props.toScreen}
            area={props.area}
            onKind={(kind) => props.dispatch('pen.setKind', { kind })}
            onSlides={(on) => props.dispatch('pen.setSlides', { on })}
            onComb={(comb) => props.dispatch('shape.configure', { comb })}
            onCorner={(patch, keep) => {
              if (keep) {
                props.dispatch('pen.setCorner', patch);
              } else if (patch) {
                props.mode.corner(patch, false);
              } else {
                void props.mode.revert();
              }
            }}
            onClean={() => props.dispatch('pen.clean')}
            onRemove={() => props.dispatch('pen.delete')}
          />
        )}
      </Show>
      <Show when={props.mode.cleaning()}>
        {(cleaning) => (
          <CleanBar
            cleaning={cleaning()}
            toScreen={props.toScreen}
            area={props.area}
            onStrength={(strength) => props.mode.setCleaning(strength)}
            onBrush={(on) => props.dispatch('pen.setCleanBrush', { on })}
            onKeep={() => props.dispatch('pen.finish')}
            onDrop={() => props.dispatch('pen.release')}
          />
        )}
      </Show>
    </>
  )
});
