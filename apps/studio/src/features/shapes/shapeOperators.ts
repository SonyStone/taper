import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { PaintCommand } from '@taperpaint/core/protocol';
import { maxStabilizerLevel } from '@taperpaint/core/strokeSettings';
import { untrack } from 'solid-js';
import { z } from 'zod';
import { defineDocumentOperator, type AnyOperator } from '../../shared/operators/defineOperator';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';
import type { PaintTool } from '../../shared/paintTools';
import { alignedAtLeast, alignments, orderSteps } from './arrangeShapes';
import { combinations } from './combineShapes';
import { areaUses, maxGap, reaches, shapeKinds, type Shapes } from './createShapes';
import { outlinedParts } from './outlineShapes';
import { vectorCommandSchema, vectorEdit } from './vectorEdit';

/** What the commands of shapes need of their host. */
export type ShapeOperatorContext = {
  /** Absent without a drawing. */
  shapes?: Shapes;
  chooseTool: (tool: PaintTool) => void;
  engine: { canEdit: () => boolean };
  runEdit: (command: Extract<PaintCommand, { type: 'edit' }>, requestId: string) => Promise<OperationSettlement>;
};

const documentOperator = defineDocumentOperator<ShapeOperatorContext>();

/** The commands of the shape tool; those of its modes are with them. */
export const shapeOperators: readonly AnyOperator<ShapeOperatorContext>[] = [
  documentOperator({
    id: 'shape.edit',
    label: 'Change shapes',
    description: 'Adds, changes or removes shapes of a vector layer, as one undo step.',
    scope: 'document',
    modal: 'edit',
    params: vectorCommandSchema,
    when: (s) => s.engine.canEdit(),
    run: (s, command, requestId) => s.runEdit(vectorEdit.command(command), requestId)
  }),
  ...defineOperatorsOf((context: ShapeOperatorContext) => context.shapes, (operator) => [
    operator({
      id: 'shape.configure',
      label: 'Configure shapes',
      description: 'Chooses what the shape tool draws and how the next shape looks. The kind select is the tool that takes hold of shapes.',
      params: z.object({
        kind: z.enum(shapeKinds), snaps: z.boolean(), filled: z.boolean(), stroked: z.boolean(), penFilled: z.boolean(), penStroked: z.boolean(),
        width: z.number(), radius: z.number(), smoothing: z.number().int().min(0).max(maxStabilizerLevel), pressure: z.boolean(),
        reach: z.number().min(reaches.min).max(reaches.max), areas: z.enum(areaUses), gap: z.number().min(0).max(maxGap), comb: z.boolean()
      }).partial(),
      run: (shapes, { kind, ...patch }, { chooseTool }) => {
        shapes.update({ ...patch, ...(kind && kind !== 'select' && { kind }) });
        if (kind === 'select') {
          chooseTool('select');
        } else if (kind && untrack(shapes.settings).kind === 'select') {
          chooseTool('shape');
        }
      }
    }),
    operator({
      id: 'shape.delete',
      label: 'Delete shape',
      description: 'Removes the selected shapes.',
      when: (shapes) => shapes.chosen().length > 0,
      run: (shapes) => { void shapes.remove(); }
    }),
    operator({
      id: 'shape.duplicate',
      label: 'Duplicate shape',
      description: 'Puts copies of the selected shapes beside them.',
      when: (shapes) => shapes.chosen().length > 0,
      run: (shapes) => { void shapes.duplicate(); }
    }),
    operator({
      id: 'shape.select',
      label: 'Select shape',
      description: 'Selects a shape by its layer and id, with the tool that selects where no tool for shapes is chosen; adds puts it to the selected ones or takes it from them.',
      params: z.object({ layerId: z.string(), id: z.string(), adds: z.boolean().optional() }),
      run: (shapes, { layerId, id, adds }, { chooseTool }) => {
        if (!shapes.active()) {
          chooseTool('select');
        }

        shapes.pick(layerId, id, adds);
      }
    }),
    operator({
      id: 'shape.deselect',
      label: 'Deselect shape',
      when: (shapes) => shapes.chosen().length > 0,
      run: (shapes) => { shapes.deselect(); }
    }),
    operator({
      id: 'shape.combine',
      label: 'Combine shapes',
      description: 'Makes one shape of the selected ones: all of their area, the bottom one without the others, what all share, or what only one covers.',
      params: z.object({ how: z.enum(combinations) }),
      when: (shapes) => shapes.chosen().length > 1,
      run: async (shapes, { how }) => { await shapes.combine(how); }
    }),
    operator({
      id: 'shape.order',
      label: 'Order shapes',
      description: 'Puts the selected shapes over or under all others of their layer, or past the next one they overlap.',
      params: z.object({ step: z.enum(orderSteps) }),
      when: (shapes, params) => (params ? [params.step] : orderSteps).some((step) => shapes.canOrder(step)),
      run: (shapes, { step }) => { void shapes.order(step); }
    }),
    operator({
      id: 'shape.align',
      label: 'Align shapes',
      description: 'Lines the selected shapes up by a side or the middle of the box around them, or evens out the gaps between three or more.',
      params: z.object({ how: z.enum(alignments) }),
      when: (shapes, params) => shapes.chosen().length >= alignedAtLeast(params?.how ?? 'left'),
      run: (shapes, { how }) => { void shapes.align(how); }
    }),
    operator({
      id: 'shape.turnBox',
      label: 'Box along the shape',
      description: 'Turns the box around the selected paths to where it fits them closest, or a turned one upright. The shapes stay as they are, and their handles stretch them along the box.',
      when: (shapes) => shapes.canTurnBox(),
      run: (shapes) => { void shapes.turnBox(); }
    }),
    operator({
      id: 'shape.makePaths',
      label: 'Make paths',
      description: 'Makes a path of each letter of the selected text, or of the area of the selected shapes\u2019 lines, which look the same and can be changed point by point.',
      params: z.object({ of: z.enum(outlinedParts) }),
      when: (shapes, params) => (params ? shapes.canOutline(params.of) : outlinedParts.some((what) => shapes.canOutline(what))),
      run: async (shapes, { of }, { chooseTool }) => {
        const settled = await shapes.outline(of);
        // The letters are no text any more, and are changed with the tool of shapes.
        if (of === 'letters' && settled?.status === 'committed') {
          chooseTool('select');
        }
      }
    }),
    operator({
      id: 'shape.setSeveral',
      label: 'Select several',
      description: 'Has taps and boxes add to the selected shapes and points instead of replacing them, as Shift does.',
      params: z.object({ on: z.boolean() }),
      run: (shapes, { on }) => shapes.setSeveral(on)
    })
  ])
];
