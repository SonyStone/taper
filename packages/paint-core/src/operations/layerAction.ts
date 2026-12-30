import { blendModes } from '@taperpaint/gpu/blendModes';
import { z } from 'zod';
import { adjustmentSettingsSchema } from '../adjustments';
import { layerFrameSchema } from '../frame';
import { layerEffectSchema } from '../layerEffects';

const layerId = z.string().min(1);

/** Exact opacity of a raster layer or folder, in the range 0 to 1. */
export const layerOpacitySchema = z.number().min(0).max(1);

/** Raster and folder blend modes. The document checks which modes a given node supports. */
export const layerBlendSchema = z.enum([...blendModes, 'pass-through']);

/** Placement relative to a sibling in a folder or at the document root. */
export const layerPlaceSchema = z.object({
  parentId: layerId.nullable(),
  anchorId: layerId.optional(),
  side: z.enum(['above', 'below'])
});

/** Document layer actions, shared by the document model, editor operators and worker ingress. */
export const layerActionSchema = z.union([
  z.object({ type: z.literal('delete'), ids: z.array(layerId).readonly() }),
  z.object({ type: z.enum(['delete', 'duplicate', 'merge-down', 'ungroup']), id: layerId }),
  z.object({ type: z.literal('select'), id: layerId, target: z.enum(['pixels', 'mask']).optional() }),
  z.object({ type: z.enum(['add-mask', 'delete-mask', 'apply-mask']), id: layerId }),
  /** Leaves a vector layer its pixels without the shapes they were drawn from, for painting on it. */
  z.object({ type: z.literal('rasterize'), id: layerId }),
  z.object({
    type: z.literal('update-mask'),
    id: layerId,
    patch: z.strictObject({
      enabled: z.boolean().optional(),
      linked: z.boolean().optional(),
      inverted: z.boolean().optional()
    })
  }),
  z.object({
    type: z.literal('add'),
    place: layerPlaceSchema.optional(),
    /** What the new layer starts with, so that adding it stays one undo step; with `strokes` it keeps what is painted on it as strokes. */
    patch: z.strictObject({ clipping: z.boolean().optional(), blend: layerBlendSchema.optional(), strokes: z.literal(true).optional() }).optional()
  }),
  /** Adds an adjustment layer with `settings`, clipped to what is right below it with `clipping`. */
  z.object({
    type: z.literal('add-adjustment'),
    settings: adjustmentSettingsSchema,
    place: layerPlaceSchema.optional(),
    clipping: z.boolean().optional()
  }),
  /** Gives an adjustment layer new settings. */
  z.object({ type: z.literal('adjust'), id: layerId, settings: adjustmentSettingsSchema }),
  z.object({ type: z.literal('add-group'), place: layerPlaceSchema.optional() }),
  z.object({ type: z.literal('group'), ids: z.array(layerId).readonly() }),
  /** Adds a frame with nodes `ids` in it, or else with an empty layer. It goes above whatever they were in, at the root. */
  z.object({
    type: z.literal('add-frame'),
    frame: layerFrameSchema,
    name: z.string().max(200).optional(),
    ids: z.array(layerId).readonly().optional()
  }),
  /** Moves frames together with everything in them, in whole document pixels. */
  z.object({ type: z.literal('move-frame'), id: layerId, dx: z.int(), dy: z.int() }),
  z.object({ type: z.literal('move-frame'), ids: z.array(layerId).min(1).readonly(), dx: z.int(), dy: z.int() }),
  /** The same with a way of its own for each frame. */
  z.object({ type: z.literal('move-frame'), moves: z.array(z.object({ id: layerId, dx: z.int(), dy: z.int() })).min(1).readonly() }),
  /** Sets whether frames hide what is outside of them. */
  z.object({ type: z.literal('clip-frames'), ids: z.array(layerId).min(1).readonly(), clips: z.boolean() }),
  /** Takes folders or frames apart; what is in them stays in their place. */
  z.object({ type: z.literal('ungroup'), ids: z.array(layerId).min(1).readonly() }),
  layerPlaceSchema.extend({ type: z.literal('relocate'), id: layerId, clipping: z.boolean().optional() }),
  z.object({ type: z.literal('move'), id: layerId, direction: z.literal([-1, 1]) }),
  z.object({ type: z.literal('reorder'), id: layerId, index: z.int() }),
  z.object({
    type: z.literal('update'),
    id: layerId,
    patch: z.strictObject({
      name: z.string().optional(),
      visible: z.boolean().optional(),
      opacity: layerOpacitySchema.optional(),
      fill: layerOpacitySchema.optional(),
      alphaLock: z.boolean().optional(),
      clipping: z.boolean().optional(),
      blend: layerBlendSchema.optional(),
      /** All the layer's effects; an empty list leaves none, in a saved PSD too. */
      effects: z.array(layerEffectSchema).max(100).optional(),
      /** A folder's new frame. What is inside stays where it is. */
      frame: layerFrameSchema.optional()
    })
  })
]);

/** A layer-tree command. Each action that changes layer content or structure makes one undo step. */
export type LayerAction = z.infer<typeof layerActionSchema>;

/** A position among siblings, ordered from bottom to top. */
export type LayerPlace = z.infer<typeof layerPlaceSchema>;
