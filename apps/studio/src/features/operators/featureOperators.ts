import { standardGremlinOperators } from '@taperpaint/core/fuzz/standardOperators';
import { documentOperations, type OperationSettlement } from '@taperpaint/core/operations/document';
import type { PaintCommand } from '@taperpaint/core/protocol';
import { paintSymmetrySchema } from '@taperpaint/core/symmetry';
import { z } from 'zod';
import type { createFrames } from '../frames';
import { perspectiveSchema, type createPerspective } from '../perspective';
import { propertyOperations, type PaintPropertyOwners } from '../properties';
import type { createSymmetry } from '../symmetry';
import { defineDocumentOperator, defineLocalOperator, type OperationHost, type AnyOperator } from '../../shared/operators/defineOperator';

/** Dependencies of the feature commands, shared by editor and catalogue hosts. */
export type FeatureOperatorContext = OperationHost & Pick<PaintPropertyOwners, 'camera' | 'symmetry' | 'canUpdateSymmetry'> & {
  symmetry: Pick<ReturnType<typeof createSymmetry>, 'toggle' | 'update'>;
  perspective: Pick<ReturnType<typeof createPerspective>, 'toggle' | 'setCount' | 'update'>;
  frames: Pick<ReturnType<typeof createFrames>, 'canUpdate' | 'add' | 'activate' | 'rename' | 'resize' | 'move' | 'clip' | 'remove' | 'goTo' | 'choose' | 'moveAll' | 'clipAll' | 'removeAll' | 'arrange'>;
};

/** Defines the feature commands in registry order. */
export function createFeatureOperators(): readonly AnyOperator<FeatureOperatorContext>[] {
  const localOperator = defineLocalOperator<FeatureOperatorContext>();
  const documentOperator = defineDocumentOperator<FeatureOperatorContext>();

  return [
    // Symmetry
    documentOperator({
      id: 'symmetry.toggle',
      scope: 'document',
      modal: 'safe',
      gremlin: standardGremlinOperators['symmetry.toggle'],
      label: 'Toggle symmetry',
      category: 'symmetry',
      description: 'Toggles paint symmetry on using the last enabled mode (or vertical) or off.',
      when: (s) => s.canUpdateSymmetry(),
      run: (s, _params, requestId) => runFeature(s, requestId, (send) => s.symmetry.toggle(s.camera.camera(), send))
    }),
    documentOperator({
      ...propertyOperations.symmetryMode,
      gremlin: standardGremlinOperators['symmetry.setMode'],
      when: (s) => s.canUpdateSymmetry(),
      run: (s, { mode }, requestId) => runFeature(s, requestId, (send) => s.symmetry.setMode(mode, s.camera.camera(), send))
    }),
    documentOperator({
      id: 'symmetry.configure',
      label: 'Configure symmetry',
      scope: 'document',
      modal: 'safe',
      params: paintSymmetrySchema,
      when: (s) => s.canUpdateSymmetry(),
      run: (s, settings, requestId) => runFeature(s, requestId, (send) => s.symmetry.update(settings, send))
    }),

    // Perspective guide
    documentOperator({
      id: 'perspective.toggle',
      label: 'Perspective guide',
      scope: 'document',
      modal: 'safe',
      category: 'perspective',
      description: 'Shows the perspective guide, with one vanishing point in the view the first time, or puts it away.',
      when: (s) => s.canUpdateSymmetry(),
      run: (s, _params, requestId) => runFeature(s, requestId, (send) => s.perspective.toggle(send))
    }),
    documentOperator({
      id: 'perspective.setCount',
      label: 'Set vanishing points',
      scope: 'document',
      modal: 'safe',
      category: 'perspective',
      description: 'Shows the guide with `count` vanishing points, keeping the ones it has.',
      params: z.object({ count: z.int().min(1).max(3) }),
      when: (s) => s.canUpdateSymmetry(),
      run: (s, { count }, requestId) => runFeature(s, requestId, (send) => s.perspective.setCount(count, send))
    }),
    documentOperator({
      id: 'perspective.configure',
      label: 'Configure the perspective guide',
      scope: 'document',
      modal: 'safe',
      category: 'perspective',
      description: 'Sets the guide: `points` in document pixels, whether it is `on`, and whether strokes `snap` to it.',
      params: perspectiveSchema,
      when: (s) => s.canUpdateSymmetry(),
      run: (s, settings, requestId) => runFeature(s, requestId, (send) => s.perspective.update(settings, send))
    }),

    // Frames
    documentOperator({
      id: 'frame.edit',
      label: 'Edit frames',
      scope: 'document',
      modal: 'edit',
      params: z.discriminatedUnion('action', [
        z.object({ action: z.literal('add') }),
        z.object({ action: z.literal('activate'), id: z.string().optional() }),
        z.object({ action: z.literal('rename'), id: z.string(), name: z.string() }),
        z.object({
          action: z.literal('resize'),
          id: z.string(),
          rect: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() })
        }),
        z.object({ action: z.literal('move'), id: z.string(), left: z.number(), top: z.number() }),
        z.object({ action: z.literal('clip'), id: z.string(), clips: z.boolean() }),
        z.object({ action: z.literal('remove'), id: z.string() }),
        z.object({ action: z.literal('moveAll'), ids: frameIds, dx: z.number(), dy: z.number() }),
        z.object({ action: z.literal('arrange'), ids: frameIds, gap: z.number().int().min(0).max(10_000) }),
        z.object({ action: z.literal('clipAll'), ids: frameIds, clips: z.boolean() }),
        z.object({ action: z.literal('removeAll'), ids: frameIds })
      ]),
      when: (s) => s.frames.canUpdate(),
      run(s, params, requestId) {
        switch (params.action) {
          case 'add': return s.frames.add(undefined, requestId);
          case 'activate': return s.frames.activate(params.id, requestId);
          case 'rename': return s.frames.rename(params.id, params.name, requestId);
          case 'resize': return s.frames.resize(params.id, params.rect, requestId);
          case 'move': return s.frames.move(params.id, params, requestId);
          case 'clip': return s.frames.clip(params.id, params.clips, requestId);
          case 'remove': return s.frames.remove(params.id, requestId);
          case 'moveAll': return s.frames.moveAll(params.ids, { x: params.dx, y: params.dy }, requestId);
          case 'arrange': return s.frames.arrange(params.ids, params.gap, requestId);
          case 'clipAll': return s.frames.clipAll(params.ids, params.clips, requestId);
          case 'removeAll': return s.frames.removeAll(params.ids, requestId);
        }
      }
    }),
    localOperator({
      id: 'frame.goTo',
      label: 'Fit frame in view',
      scope: 'view',
      description: 'Shows the whole of a frame, or of all of several.',
      params: z.union([z.object({ id: z.string() }), z.object({ ids: frameIds })]),
      run: (s, params) => s.frames.goTo(...('ids' in params ? params.ids : [params.id]))
    }),
    localOperator({
      id: 'frame.choose',
      label: 'Choose several frames',
      description: 'Chooses the frames that are moved, clipped, exported or taken apart together, in place of those chosen before.',
      params: z.object({ ids: z.array(z.string()) }),
      run: (s, { ids }) => { s.frames.choose(ids); }
    })
  ];
}

const frameIds = z.array(z.string()).min(1);

function runFeature(
  session: FeatureOperatorContext, requestId: string,
  update: (send: (command: Extract<PaintCommand, { type: 'feature' }>) => Promise<OperationSettlement>) => void
) {
  let outcome: Promise<OperationSettlement> | undefined;
  update(({ feature, command }) => {
    outcome = session.operate({ id: documentOperations.feature.id, params: { feature, command } }, requestId);
    return outcome;
  });
  return outcome ?? { status: 'noop', reason: 'The feature settings did not change.' } as const;
}
