import { standardGremlinOperators } from '@taperpaint/core/fuzz/standardOperators';
import { documentOperations, type OperationSettlement } from '@taperpaint/core/operations/document';
import type { PaintCommand, SelectionAction } from '@taperpaint/core/protocol';
import { artSchema } from '@taperpaint/core/vectorArt';
import { z } from 'zod';
import { paintTools, toggleTools, type SelectionBarTool, type ToggleTool } from '../../shared/paintTools';
import type { PaintTool } from '../brush';
import type { PaintEngine } from '../engine';
import type { createFill } from '../fill';
import type { createGradient } from '../gradient';
import type { createSelection } from '../selection';
import { maxStabilizerLevel } from '@taperpaint/core/strokeSettings';
import { cornerKinds } from '@taperpaint/core/vectorCorners';
import { maxShare, type LineWidth } from '../line-width';
import type { ShapeGradient } from '../shape-gradient';
import type { Bend } from '../bend';
import type { TwoLines } from '../two-lines';
import type { Parallel } from '../parallel';
import { maxWarpCells } from '../transform';
import type { Pen } from '../pen';
import type { Trace } from '../trace';
import type { Pencil } from '../pencil';
import { reshapeKinds, type Reshape } from '../reshape';
import type { LineArtLibrary } from '../line-art';
import { alignedAtLeast, alignments, areaUses, combinations, maxGap, orderSteps, outlinedParts, reaches, shapeKinds, vectorCommandSchema, vectorEdit, type Shapes } from '../shapes';
import { lineHeights, textAligns, textSizes, trackings, type Text } from '../text';
import { settleEdit } from './operatorSettlement';
import { defineDocumentOperator, defineLocalOperator, type AnyOperator } from './defineOperator';

/** Dependencies of the tool commands, shared by editor and catalogue hosts. */
export type ToolOperatorContext = {
  selection: Pick<
    ReturnType<typeof createSelection>,
    'drawing' | 'selected' | 'selectAll' | 'clear' | 'invert' | 'finish' | 'cancel' | 'setTool' | 'setMode' | 'feather' | 'updateWand'
  >;
  selectionAction: (action: SelectionAction, requestId: string) => Promise<OperationSettlement>;
  fill: Pick<ReturnType<typeof createFill>, 'update'>;
  gradient: Pick<ReturnType<typeof createGradient>, 'fillSelection' | 'update'>;
  shapes: Pick<Shapes, 'active' | 'pick' | 'update' | 'chosen' | 'remove' | 'duplicate' | 'deselect' | 'combine' | 'canOrder' | 'order' | 'align' | 'canTurnBox' | 'turnBox' | 'setSeveral' | 'canOutline' | 'outline'>;
  twoLines: Pick<TwoLines, 'start' | 'setKeepsSize' | 'back' | 'release'> & { view: () => ReturnType<TwoLines['view']> };
  bend: Pick<Bend, 'start' | 'setGrid' | 'finish' | 'release'> & { view: () => ReturnType<Bend['view']> };
  parallel: Pick<Parallel, 'start' | 'update' | 'finish' | 'release'> & { view: () => ReturnType<Parallel['view']> };
  trace: Pick<Trace, 'update' | 'finish' | 'release'> & {
    start: (id?: string) => Promise<void>; view: () => ReturnType<Trace['view']>; canStart: (id?: string) => boolean;
  };
  pen: Pick<Pen, 'drawing' | 'setKind' | 'setSlides' | 'corner' | 'remove' | 'clean' | 'setCleanBrush' | 'finish' | 'release'> & {
    view: () => ReturnType<Pen['view']>; picked: () => ReturnType<Pen['picked']>; cleaning: () => ReturnType<Pen['cleaning']>;
  };
  strokeBrushes: { use: (preset: string) => Promise<unknown> };
  lineArt: Pick<LineArtLibrary, 'canMake' | 'make' | 'find' | 'use' | 'remove'>;
  pencil: Pick<Pencil, 'setCuts'>;
  reshape: Pick<Reshape, 'setKind'>;
  shapeGradient: Pick<ShapeGradient, 'works' | 'kind' | 'picked' | 'canRemove' | 'setPart' | 'setKind' | 'reverse' | 'setStop' | 'remove' | 'release'>;
  lineWidth: Pick<LineWidth, 'works' | 'picked' | 'setOneSided' | 'setWidth' | 'remove' | 'release' | 'shape'>;
  text: Pick<Text, 'style' | 'line' | 'setLine' | 'leaveLine' | 'lineOffer' | 'takeLine'>;
  runEdit: (command: Extract<PaintCommand, { type: 'edit' }>, requestId: string) => Promise<OperationSettlement>;
  chooseTool: (next: PaintTool) => void;
  toggleTool: (next: ToggleTool) => void;
  selectionTool: () => SelectionBarTool | undefined;
  engine: Pick<PaintEngine, 'canEdit'>;
};

/** Paint tool identifiers accepted by `tool.choose`. */
export const paintToolSchema = z.enum(paintTools);

/** Tools that toggle back to the previous brush slot. */
export const toggleToolSchema = z.enum(toggleTools);

/** Selection sub-tools accepted by `selection.setTool`. */
export const selectionToolSchema = z.enum(['lasso', 'polygon', 'rectangle', 'ellipse', 'wand']);

/** Defines the tool commands in registry order. */
export function createToolOperators(): readonly AnyOperator<ToolOperatorContext>[] {
  const localOperator = defineLocalOperator<ToolOperatorContext>();
  const documentOperator = defineDocumentOperator<ToolOperatorContext>();

  return [
    // Tools
    localOperator({
      id: 'tool.choose',
      gremlin: standardGremlinOperators['tool.choose'],
      label: 'Choose tool',
      category: 'tool',
      description: 'Switches to the specified paint tool.',
      params: z.object({ tool: paintToolSchema }),
      run: (s, { tool }) => s.chooseTool(tool)
    }),
    localOperator({
      id: 'tool.toggle',
      gremlin: standardGremlinOperators['tool.toggle'],
      label: 'Toggle tool',
      category: 'tool',
      description: 'Toggles a tool back to the previous brush slot.',
      params: z.object({ tool: toggleToolSchema }),
      run: (s, { tool }) => s.toggleTool(tool)
    }),
    localOperator({
      id: 'tool.chooseWand',
      label: 'Magic wand',
      category: 'tool',
      description: 'Selects the magic wand selection tool and switches to the lasso tool.',
      run: (s) => {
        s.selection.setTool('wand');
        s.chooseTool('lasso');
      }
    }),

    localOperator({
      id: 'tool.choosePen',
      label: 'Pen',
      category: 'tool',
      description: 'Switches to the shape tool with its pen, which draws paths and changes the points of the selected shape.',
      run: (s) => {
        s.shapes.update({ kind: 'pen' });
        s.chooseTool('shape');
      }
    }),

    localOperator({
      id: 'tool.choosePencil',
      label: 'Pencil',
      category: 'tool',
      description: 'Switches to the shape tool with its pencil, which makes clean paths of lines drawn by hand and cuts lines where they cross.',
      run: (s) => {
        s.shapes.update({ kind: 'pencil' });
        s.chooseTool('shape');
      }
    }),
    localOperator({
      id: 'tool.chooseAreas',
      label: 'Areas',
      category: 'tool',
      description: 'Switches to the shape tool with its areas, which fills what lies between lines and joins or cuts parts of shapes.',
      run: (s) => {
        s.shapes.update({ kind: 'areas' });
        s.chooseTool('shape');
      }
    }),
    localOperator({
      id: 'pencil.setCuts',
      label: 'Cut lines',
      description: 'Has a sweep of the pencil take away the pieces of lines it goes over, each as far as the next crossing.',
      params: z.object({ on: z.boolean() }),
      run: (s, { on }) => s.pencil.setCuts(on)
    }),

    localOperator({
      id: 'tool.chooseWidths',
      label: 'Line widths',
      category: 'tool',
      description: 'Switches to the shape tool with its line widths, which make the line of the selected shape wider and thinner on its way.',
      run: (s) => {
        s.shapes.update({ kind: 'width' });
        s.chooseTool('shape');
      }
    }),
    localOperator({
      id: 'width.setOneSided',
      label: 'One side only',
      description: 'Has a drag of a line width change only the side it is on.',
      params: z.object({ on: z.boolean() }),
      run: (s, { on }) => s.lineWidth.setOneSided(on)
    }),
    localOperator({
      id: 'width.shape',
      label: 'Shape the line',
      description: 'Brings the selected line to a point at its ends, or makes it as wide all along.',
      params: z.object({ taper: z.boolean() }),
      when: (s) => s.lineWidth.works(),
      run: (s, { taper }) => s.lineWidth.shape(taper)
    }),
    localOperator({
      id: 'width.set',
      label: 'Set the width here',
      description: 'Makes the line at the picked place this share of its width.',
      params: z.object({ share: z.number().min(0).max(maxShare) }),
      when: (s) => s.lineWidth.picked() !== undefined,
      run: (s, { share }) => s.lineWidth.setWidth(share)
    }),
    localOperator({
      id: 'width.delete',
      label: 'Delete the width here',
      when: (s) => s.lineWidth.picked() !== undefined,
      run: (s) => s.lineWidth.remove()
    }),
    localOperator({
      id: 'width.release',
      label: 'Let go of the width',
      when: (s) => s.lineWidth.picked() !== undefined,
      run: (s) => s.lineWidth.release()
    }),

    localOperator({
      id: 'tool.chooseReshape',
      label: 'Reshape',
      category: 'tool',
      description: 'Switches to the shape tool with its reshaping, which pushes, smooths and thickens the outline of the selected shape by hand.',
      run: (s) => {
        s.shapes.update({ kind: 'reshape' });
        s.chooseTool('shape');
      }
    }),

    localOperator({
      id: 'reshape.setKind',
      label: 'What the reshaping brush does',
      description: 'Has the brush of the reshaping push outlines along, twirl or pinch them around the press, smooth them, or make lines thicker or thinner where it rubs them.',
      params: z.object({ kind: z.enum(reshapeKinds) }),
      run: (s, { kind }) => s.reshape.setKind(kind)
    }),
    localOperator({
      id: 'tool.chooseShapeGradient',
      label: 'Gradient on a shape',
      category: 'tool',
      description: 'Switches to the shape tool with its gradients, which paint the selected shape with colors that run into each other.',
      run: (s) => {
        s.shapes.update({ kind: 'gradient' });
        s.chooseTool('shape');
      }
    }),
    localOperator({
      id: 'shapeGradient.setPart',
      label: 'Gradient on fill or line',
      description: 'Has the gradient tool of shapes work on the fill or on the line of a shape that has both.',
      params: z.object({ part: z.enum(['fill', 'line']) }),
      run: (s, { part }) => s.shapeGradient.setPart(part)
    }),
    localOperator({
      id: 'shapeGradient.setKind',
      label: 'Give the shape a gradient',
      description: 'Paints the selected shape with a gradient from one side to the other, or from the middle outwards, or changes the one it has to that.',
      params: z.object({ kind: z.enum(['linear', 'radial']) }),
      when: (s) => s.shapeGradient.works(),
      run: (s, { kind }) => s.shapeGradient.setKind(kind)
    }),
    localOperator({
      id: 'shapeGradient.reverse',
      label: 'Reverse the gradient',
      when: (s) => s.shapeGradient.kind() !== undefined,
      run: (s) => s.shapeGradient.reverse()
    }),
    localOperator({
      id: 'shapeGradient.setStop',
      label: 'Set the color here',
      description: 'Gives the picked color of the gradient another color or opacity.',
      params: z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), alpha: z.number().min(0).max(1).optional() }),
      when: (s) => s.shapeGradient.picked() !== undefined,
      run: (s, patch) => s.shapeGradient.setStop(patch)
    }),
    localOperator({
      id: 'shapeGradient.delete',
      label: 'Delete the color here',
      when: (s) => s.shapeGradient.canRemove(),
      run: (s) => s.shapeGradient.remove()
    }),
    localOperator({
      id: 'shapeGradient.release',
      label: 'Let go of the color',
      when: (s) => s.shapeGradient.picked() !== undefined,
      run: (s) => s.shapeGradient.release()
    }),

    // Selection
    localOperator({
      id: 'selection.setMode',
      label: 'Set selection mode',
      params: z.object({ mode: z.enum(['replace', 'add', 'subtract', 'intersect']) }),
      run: (s, { mode }) => {
        s.selection.setMode(mode);
      }
    }),
    localOperator({
      id: 'selection.configureWand',
      label: 'Configure Magic Wand',
      description: 'Updates color tolerance, connectivity, sampling source, or antialiasing for the Magic Wand.',
      params: z.object({
        tolerance: z.number(), contiguous: z.boolean(), source: z.enum(['layer', 'all']), antialias: z.boolean()
      }).partial(),
      run: (s, patch) => s.selection.updateWand(patch)
    }),
    localOperator({
      id: 'fill.configure',
      label: 'Configure Fill',
      description: 'Updates the bucket fill’s tolerance, coverage, sampling, or opacity.',
      params: z.object({
        tolerance: z.number(), expand: z.number(), gap: z.number(),
        antialias: z.boolean(), opacity: z.number(), source: z.enum(['all', 'layer'])
      }).partial(),
      run: (s, patch) => s.fill.update(patch)
    }),
    localOperator({
      id: 'gradient.configure',
      label: 'Configure gradient',
      description: 'Updates the gradient shape, repeat, stops, opacity, or color mixing.',
      params: z.object({
        kind: z.enum(['linear', 'radial', 'angle', 'diamond']), repeat: z.enum(['none', 'repeat', 'reflect']),
        stops: z.array(z.object({ position: z.number(), color: z.string(), alpha: z.number() })),
        opacity: z.number(), mixing: z.enum(['linear', 'classic'])
      }).partial(),
      run: (s, patch) => s.gradient.update(patch)
    }),

    // Shapes
    localOperator({
      id: 'shape.configure',
      label: 'Configure shapes',
      description: 'Chooses what the shape tool draws and how the next shape looks.',
      params: z.object({
        kind: z.enum(shapeKinds), snaps: z.boolean(), filled: z.boolean(), stroked: z.boolean(), penFilled: z.boolean(), penStroked: z.boolean(),
        width: z.number(), radius: z.number(), smoothing: z.number().int().min(0).max(maxStabilizerLevel), pressure: z.boolean(),
        reach: z.number().min(reaches.min).max(reaches.max), areas: z.enum(areaUses), gap: z.number().min(0).max(maxGap), comb: z.boolean()
      }).partial(),
      run: (s, patch) => s.shapes.update(patch)
    }),
    localOperator({
      id: 'shape.setBrush',
      label: 'Change the brush of strokes',
      description: 'Paints the selected strokes of a layer of strokes with a brush by its preset id, at the size it has.',
      params: z.object({ preset: z.string() }),
      when: (s) => s.shapes.chosen().some(({ stroke }) => stroke?.brush),
      run: async (s, { preset }) => { await s.strokeBrushes.use(preset); }
    }),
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
    localOperator({
      id: 'shape.delete',
      label: 'Delete shape',
      description: 'Removes the selected shapes.',
      when: (s) => s.shapes.chosen().length > 0,
      run: (s) => { void s.shapes.remove(); }
    }),
    localOperator({
      id: 'shape.duplicate',
      label: 'Duplicate shape',
      description: 'Puts copies of the selected shapes beside them.',
      when: (s) => s.shapes.chosen().length > 0,
      run: (s) => { void s.shapes.duplicate(); }
    }),
    localOperator({
      id: 'shape.select',
      label: 'Select shape',
      description: 'Selects a shape by its layer and id, with the shape tool where no tool for shapes is chosen; adds puts it to the selected ones or takes it from them.',
      params: z.object({ layerId: z.string(), id: z.string(), adds: z.boolean().optional() }),
      run: (s, { layerId, id, adds }) => {
        if (!s.shapes.active()) {
          s.chooseTool('shape');
        }

        s.shapes.pick(layerId, id, adds);
      }
    }),
    localOperator({
      id: 'shape.deselect',
      label: 'Deselect shape',
      when: (s) => s.shapes.chosen().length > 0,
      run: (s) => { s.shapes.deselect(); }
    }),
    localOperator({
      id: 'shape.combine',
      label: 'Combine shapes',
      description: 'Makes one shape of the selected ones: all of their area, the bottom one without the others, what all share, or what only one covers.',
      params: z.object({ how: z.enum(combinations) }),
      when: (s) => s.shapes.chosen().length > 1,
      run: async (s, { how }) => { await s.shapes.combine(how); }
    }),
    localOperator({
      id: 'shape.order',
      label: 'Order shapes',
      description: 'Puts the selected shapes over or under all others of their layer, or past the next one they overlap.',
      params: z.object({ step: z.enum(orderSteps) }),
      when: (s, params) => (params ? [params.step] : orderSteps).some((step) => s.shapes.canOrder(step)),
      run: (s, { step }) => { void s.shapes.order(step); }
    }),
    localOperator({
      id: 'shape.align',
      label: 'Align shapes',
      description: 'Lines the selected shapes up by a side or the middle of the box around them, or evens out the gaps between three or more.',
      params: z.object({ how: z.enum(alignments) }),
      when: (s, params) => s.shapes.chosen().length >= alignedAtLeast(params?.how ?? 'left'),
      run: (s, { how }) => { void s.shapes.align(how); }
    }),
    localOperator({
      id: 'shape.turnBox',
      label: 'Box along the shape',
      description: 'Turns the box around the selected paths to where it fits them closest, or a turned one upright. The shapes stay as they are, and their handles stretch them along the box.',
      when: (s) => s.shapes.canTurnBox(),
      run: (s) => { void s.shapes.turnBox(); }
    }),
    localOperator({
      id: 'shape.makePaths',
      label: 'Make paths',
      description: 'Makes a path of each letter of the selected text, or of the area of the selected shapes\u2019 lines, which look the same and can be changed point by point.',
      params: z.object({ of: z.enum(outlinedParts) }),
      when: (s, params) => (params ? s.shapes.canOutline(params.of) : outlinedParts.some((what) => s.shapes.canOutline(what))),
      run: async (s, { of }) => {
        const settled = await s.shapes.outline(of);
        // The letters are no text any more, and are changed with the tool of shapes.
        if (of === 'letters' && settled?.status === 'committed') {
          s.shapes.update({ kind: 'select' });
          s.chooseTool('shape');
        }
      }
    }),
    localOperator({
      id: 'shape.makeLineArt',
      label: 'Make a drawing for lines',
      description: 'Keeps the selected shapes as a drawing that lines can be made of, bent along them; it joins the list of line styles, and the shapes stay as they are.',
      when: (s) => s.lineArt.canMake(),
      run: async (s) => { await s.lineArt.make(); }
    }),
    localOperator({
      id: 'shape.setLineArt',
      label: 'Make lines of a drawing',
      description: 'Has the selected shapes, and the next line drawn, made of a drawing bent along the line: one of the list by its name, or one given in full. Null makes them plain lines again.',
      params: z.object({ art: z.union([artSchema, z.string()]).nullable() }),
      run: (s, { art }) => {
        const chosen = typeof art === 'string' ? s.lineArt.find(art) : art;
        if (chosen === undefined) {
          throw new Error('There is no such drawing for lines any more.');
        }

        void s.lineArt.use(chosen);
      }
    }),
    localOperator({
      id: 'shape.removeLineArt',
      label: 'Take a drawing for lines off the list',
      description: 'Lines that are made of it stay as they are.',
      params: z.object({ name: z.string() }),
      run: async (s, { name }) => { await s.lineArt.remove(name); }
    }),
    localOperator({
      id: 'parallel.start',
      label: 'Parallel outline',
      description: 'Shows an outline beside the selected shapes, which parallel.configure moves, until parallel.finish keeps it or parallel.release drops it.',
      when: (s) => s.shapes.chosen().length > 0,
      run: (s) => {
        // Shapes are what it is about, wherever they were chosen.
        s.shapes.update({ kind: 'select' });
        s.chooseTool('shape');
        return s.parallel.start();
      }
    }),
    localOperator({
      id: 'parallel.configure',
      label: 'Configure the parallel outline',
      description: 'Sets how far the outline that shows is from the shapes, in pixels, less than nothing being inwards or the right side of a line; whether its corners stay pointed; and whether it goes all around open lines.',
      params: z.object({ distance: z.number().min(-5000).max(5000), pointed: z.boolean(), around: z.boolean() }).partial(),
      when: (s) => s.parallel.view() !== undefined,
      run: (s, patch) => s.parallel.update(patch)
    }),
    localOperator({
      id: 'parallel.finish',
      label: 'Keep the parallel outline',
      description: 'Puts the outline that shows beside the shapes on their layer, as a path of its own.',
      when: (s) => s.parallel.view()?.problem === undefined && s.parallel.view() !== undefined,
      run: async (s) => { await s.parallel.finish(); }
    }),
    localOperator({
      id: 'parallel.release',
      label: 'Drop the parallel outline',
      when: (s) => s.parallel.view() !== undefined,
      run: (s) => s.parallel.release()
    }),
    localOperator({
      id: 'twoLines.start',
      label: 'Place by two lines',
      description: 'Has the next line drawn on the selected shapes come to where the one after it is drawn: they move, turn and grow with it.',
      when: (s) => s.shapes.chosen().length > 0,
      run: (s) => {
        s.shapes.update({ kind: 'select' });
        s.chooseTool('shape');
        s.twoLines.start();
      }
    }),
    localOperator({
      id: 'twoLines.configure',
      label: 'Configure placing by two lines',
      description: 'Chooses whether shapes placed by two lines keep their size and are only moved and turned.',
      params: z.object({ keepsSize: z.boolean() }),
      run: (s, { keepsSize }) => s.twoLines.setKeepsSize(keepsSize)
    }),
    localOperator({
      id: 'twoLines.back',
      label: 'Take back the first line',
      when: (s) => s.twoLines.view() !== undefined,
      run: (s) => s.twoLines.back()
    }),
    localOperator({
      id: 'twoLines.release',
      label: 'Leave the shapes where they are',
      when: (s) => s.twoLines.view() !== undefined,
      run: (s) => s.twoLines.release()
    }),
    localOperator({
      id: 'bend.start',
      label: 'Bend shapes',
      description: 'Shows a grid over the selected shapes, whose points bend them, until bend.finish keeps that or bend.release drops it. Boxes and letters become paths.',
      when: (s) => s.shapes.chosen().some(({ stroke }) => !stroke?.brush),
      run: (s) => {
        s.shapes.update({ kind: 'select' });
        s.chooseTool('shape');
        return s.bend.start();
      }
    }),
    localOperator({
      id: 'bend.setGrid',
      label: 'Set the grid that bends shapes',
      description: 'Puts the grid on so many patches per side, which keeps its shape. In a finer one a point bends less of the shapes.',
      params: z.object({ cells: z.number().int().min(1).max(maxWarpCells) }),
      when: (s) => s.bend.view() !== undefined,
      run: (s, { cells }) => s.bend.setGrid(cells)
    }),
    localOperator({
      id: 'bend.finish',
      label: 'Keep the bend',
      description: 'Puts the shapes into the drawing as the grid bends them.',
      when: (s) => s.bend.view() !== undefined,
      run: async (s) => { await s.bend.finish(); }
    }),
    localOperator({
      id: 'bend.release',
      label: 'Drop the bend',
      when: (s) => s.bend.view() !== undefined,
      run: (s) => s.bend.release()
    }),
    localOperator({
      id: 'trace.start',
      label: 'Turn into shapes',
      modal: 'edit',
      description: 'Shows shapes made of what is painted on the active or specified layer, or of its selected part, which trace.configure changes, until trace.finish keeps them or trace.release drops them.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s, params) => s.trace.canStart(params?.id),
      run: (s, params) => s.trace.start(params?.id)
    }),
    localOperator({
      id: 'trace.configure',
      label: 'Configure the shapes of the picture',
      description: 'Sets whether areas of color or the lines of a drawing are made of the picture, how much detail areas keep, and how dark lines are at least, both in percent.',
      params: z.object({ kind: z.enum(['areas', 'lines']), detail: z.number().min(0).max(100), darkness: z.number().min(1).max(100) }).partial(),
      when: (s) => s.trace.view() !== undefined,
      run: (s, patch) => s.trace.update(patch)
    }),
    localOperator({
      id: 'trace.finish',
      label: 'Keep the shapes of the picture',
      description: 'Puts the shapes that show into a layer of their own, which stands in for that of the picture.',
      when: (s) => !!s.trace.view()?.count && !s.trace.view()?.busy,
      run: async (s) => { await s.trace.finish(); }
    }),
    localOperator({
      id: 'trace.release',
      label: 'Drop the shapes of the picture',
      when: (s) => s.trace.view() !== undefined,
      run: (s) => s.trace.release()
    }),
    localOperator({
      id: 'shape.setSeveral',
      label: 'Select several',
      description: 'Has taps and boxes add to the selected shapes and points instead of replacing them, as Shift does.',
      params: z.object({ on: z.boolean() }),
      run: (s, { on }) => s.shapes.setSeveral(on)
    }),

    // Pen
    localOperator({
      id: 'pen.setKind',
      label: 'Set the kind of points',
      description: 'Makes the picked points sharp corners, corners with handles or smooth.',
      params: z.object({ kind: z.enum(['sharp', 'corner', 'smooth']) }),
      when: (s) => s.pen.picked() !== undefined,
      run: (s, { kind }) => s.pen.setKind(kind)
    }),
    localOperator({
      id: 'pen.setSlides',
      label: 'Slide points along the line',
      description: 'Has a drag of a point move it along the line, which keeps its shape.',
      params: z.object({ on: z.boolean() }),
      run: (s, { on }) => s.pen.setSlides(on)
    }),
    localOperator({
      id: 'pen.setCorner',
      label: 'Round corners',
      description: 'Rounds or cuts the picked bends of a path; the points stay, and a radius of 0 brings the corner back.',
      params: z.object({ radius: z.number().min(0).max(1_000_000), kind: z.enum(cornerKinds) }).partial(),
      when: (s) => s.pen.picked()?.corner !== undefined,
      run: (s, patch) => s.pen.corner(patch)
    }),
    localOperator({
      id: 'pen.delete',
      label: 'Delete points',
      description: 'Takes the picked points or handles away; the line keeps its shape as far as it can.',
      when: (s) => !!s.pen.view()?.picks.length,
      run: (s) => s.pen.remove()
    }),
    localOperator({
      id: 'pen.clean',
      label: 'Clean up points',
      description: 'Shows the line without points it can do without, between the picked ones or all along it, until pen.finish keeps that or pen.release drops it.',
      when: (s) => s.pen.picked() !== undefined,
      run: (s) => s.pen.clean()
    }),
    localOperator({
      id: 'pen.setCleanBrush',
      label: 'Clean with a brush',
      description: 'While points are cleaned, has only those go that the pen passes.',
      params: z.object({ on: z.boolean() }),
      when: (s) => s.pen.cleaning() !== undefined,
      run: (s, { on }) => s.pen.setCleanBrush(on)
    }),
    localOperator({
      id: 'pen.finish',
      label: 'End the line',
      description: 'Ends the line the pen draws where it is, or keeps the cleaned points.',
      when: (s) => s.pen.drawing() || s.pen.cleaning() !== undefined,
      run: (s) => s.pen.finish()
    }),
    localOperator({
      id: 'pen.release',
      label: 'Let go of points',
      description: 'Ends the line the pen draws, brings cleaned points back, or lets go of the picked points.',
      when: (s) => s.pen.drawing() || s.pen.cleaning() !== undefined || !!s.pen.view()?.picks.length,
      run: (s) => s.pen.release()
    }),

    // Text
    localOperator({
      id: 'text.configure',
      label: 'Configure text',
      description: 'Chooses how the text being written, the selected text and the next text look.',
      params: z.object({
        font: z.string().min(1).max(200), weight: z.number().int().min(1).max(1000), size: z.number().min(textSizes.min).max(textSizes.max),
        lineHeight: z.number().min(lineHeights.min).max(lineHeights.max), align: z.enum(textAligns),
        tracking: z.number().min(trackings.min).max(trackings.max),
        bold: z.boolean(), italic: z.boolean(), underline: z.boolean(), strike: z.boolean()
      }).partial(),
      run: (s, patch) => s.text.style(patch)
    }),
    localOperator({
      id: 'text.takeLine',
      label: 'Text on the line',
      description: 'Starts text along the line of the selected shape, or puts the selected text on the line of the shape selected with it. The text gets a line of its own, and the shape stays.',
      when: (s) => s.text.lineOffer() !== undefined,
      run: (s) => s.text.takeLine()
    }),
    localOperator({
      id: 'text.setLine',
      label: 'Place text on its line',
      description: 'Turns text on a line over to the other side of it, or changes how many pixels over the line it stands.',
      params: z.object({ flipped: z.boolean(), lift: z.number().min(-1_000_000).max(1_000_000) }).partial(),
      when: (s) => s.text.line() !== undefined,
      run: (s, patch) => s.text.setLine(patch)
    }),
    localOperator({
      id: 'text.leaveLine',
      label: 'Take text off its line',
      description: 'Makes text on a line straight, where it was held on the line.',
      when: (s) => s.text.line() !== undefined,
      run: (s) => s.text.leaveLine()
    }),
    documentOperator({
      id: 'selection.copy',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Copy selection',
      category: 'selection',
      description: 'Copies selected pixels from the active layer into the editor clipboard.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('copy', requestId)
    }),
    documentOperator({
      id: 'selection.cut',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Cut selection',
      category: 'selection',
      description: 'Cuts selected pixels from the active layer into the editor clipboard.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('cut', requestId)
    }),
    documentOperator({
      id: 'selection.paste',
      gremlin: { weight: 2, selection: 'clipboard' },
      scope: 'document',
      modal: 'selection',
      label: 'Paste selection',
      category: 'selection',
      description: 'Pastes copied pixels into the active layer.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('paste', requestId)
    }),
    documentOperator({
      id: 'selection.delete',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Delete selection',
      category: 'selection',
      description: 'Clears selected pixels from the active layer.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('delete', requestId)
    }),
    documentOperator({
      id: 'selection.copyToLayer',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Copy to new layer',
      category: 'selection',
      description: 'Copies selected pixels into a new layer, from the layer below when the active one has none there.',
      when: (s) => s.selection.selected(),
      run: (s, _params, requestId) => s.selectionAction('copy-layer', requestId)
    }),
    documentOperator({
      id: 'selection.moveToLayer',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Move to new layer',
      category: 'selection',
      description: 'Moves selected pixels of the active layer into a new layer.',
      when: (s) => s.selection.selected(),
      run: (s, _params, requestId) => s.selectionAction('new-layer', requestId)
    }),
    documentOperator({
      ...documentOperations.selectionPixels,
      run: (s, { action }, requestId) => s.selectionAction(action, requestId)
    }),
    documentOperator({
      id: 'selection.fill',
      label: 'Fill with foreground',
      description: 'Fills the current selection with the foreground color in one undo step.',
      scope: 'document',
      modal: 'edit',
      when: (s) => s.engine.canEdit(),
      run: (s, _params, requestId) => s.gradient.fillSelection(requestId)
    }),
    documentOperator({
      id: 'selection.feather',
      label: 'Feather selection',
      scope: 'view',
      modal: 'selection-outline',
      params: z.object({ radius: z.number().nonnegative() }),
      run: (s, { radius }, requestId) => settleEdit(s.selection.feather(radius, requestId))
    }),
    documentOperator({
      id: 'selection.selectAll',
      gremlin: { weight: 2 },
      scope: 'view',
      modal: 'selection-outline',
      label: 'Select all',
      category: 'selection',
      description: 'Selects the entire canvas.',
      when: (s) => s.engine.canEdit(),
      run: (s, _params, requestId) => settleEdit(s.selection.selectAll(requestId))
    }),
    documentOperator({
      id: 'selection.deselect',
      gremlin: { weight: 2 },
      scope: 'view',
      modal: 'selection-outline',
      label: 'Deselect',
      category: 'selection',
      description: 'Clears the active selection and ends any selection gesture.',
      run: (s, _params, requestId) => settleEdit(s.selection.clear(requestId))
    }),
    documentOperator({
      id: 'selection.invert',
      gremlin: { weight: 2 },
      scope: 'view',
      modal: 'selection-outline',
      label: 'Invert selection',
      category: 'selection',
      description: 'Inverts the current selection.',
      when: (s) => s.engine.canEdit(),
      run: (s, _params, requestId) => settleEdit(s.selection.invert(requestId))
    }),
    documentOperator({
      id: 'selection.finish',
      scope: 'view',
      modal: 'selection-outline',
      label: 'Finish selection',
      category: 'selection',
      description: 'Closes an open polygon selection and applies it.',
      when: (s) => s.selection.drawing(),
      run: (s, _params, requestId) => settleEdit(s.selection.finish(requestId))
    }),
    localOperator({
      id: 'selection.cancel',
      scope: 'view',
      modal: 'view',
      label: 'Cancel selection gesture',
      category: 'selection',
      description: 'Cancels an active selection outline without applying it.',
      when: (s) => s.selection.drawing(),
      run: (s) => s.selection.cancel()
    }),
    localOperator({
      id: 'selection.setTool',
      gremlin: { weight: 1, samples: selectionToolSchema.options.map((tool) => ({ tool })) },
      scope: 'view',
      modal: 'view',
      label: 'Set selection tool',
      category: 'selection',
      description: 'Chooses the selection outline shape or magic wand.',
      params: z.object({ tool: selectionToolSchema }),
      run: (s, { tool }) => s.selection.setTool(tool)
    })
  ];
}
