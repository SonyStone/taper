import { createRibbonBrushSolver } from '@taperpaint/core/gpu/solvers/ribbonBrushSolver';
import { layerThumbnailObserver } from '@taperpaint/core/composition/layerThumbnailObserver';
import { createBrushResources } from '@taperpaint/abr-paint/resources';
import type { StorageFactory } from '@taperpaint/core/composition/contracts';
import { createMemoryStorage } from '@taperpaint/core/composition/memoryStorage';
import { createPaintRuntime } from '@taperpaint/core/paintRuntime';
import type { PaintOutputEnvelope } from '@taperpaint/core/protocol';
import { placeImageEdit } from '@taperpaint/core/composition/placeImageEdit';
import { symmetryFeature } from '@taperpaint/core/composition/symmetryFeature';
import { createDocument } from '@taperpaint/core/document';
import { createPaintRenderer, type PaintRendererOptions } from '@taperpaint/core/gpu/renderer';
import { createTileStore } from '@taperpaint/core/tileStore';
import { fillEdit } from '../fill/fillEdit';
import { gradientEdit } from '../gradient/gradientEdit';
import { localUndoEdit } from '../local-undo/localUndoEdit';
import { perspectiveFeature } from '../perspective/perspective';
import { layerBoundsEdit } from '../select-tool/layerBoundsEdit';
import { layersInBoxEdit } from '../select-tool/layersInBoxEdit';
import { selectionEdit } from '../selection/selectionEdit';
import { vectorEdit } from '../shapes/vectorEdit';
import { placeLayersEdit } from '../svg/placeLayersEdit';
import { readPicturesEdit } from '../svg/readPicturesEdit';
import { traceEdit } from '../trace/traceEdit';
import { transformEdit } from '../transform/transformEdit';
import { studioBrushRecipe } from './studioBrushes';

/**
 * Assembles Studio's paged drawing, browser storage, WebGPU renderer and editing tools. `postEnvelope` receives every
 * v1 output envelope for the transport; the transport supplies the canvas with `init` and receives `close` after a
 * graceful `dispose`. `onPresent` runs at GPU submission.
 */
export function createStudioRuntime(
  postEnvelope: (event: PaintOutputEnvelope) => void,
  close: () => void,
  onPresent?: PaintRendererOptions['onPresent']
) {
  return createPaintRuntime({ postEnvelope }, close, {
    document: (options) => createDocument({ ...options, paged: true }),
    storage: studioStorage,
    renderer: (canvas, onLost, options) =>
      createPaintRenderer(canvas, onLost, {
        ...options,
        brushSolvers: { ribbon: createRibbonBrushSolver, ...options?.brushSolvers },
        shouldNotifyPresent: onPresent
          ? (target) => (target === canvas) ||
            (!!options?.onPresent && (options.shouldNotifyPresent?.(target) ?? true))
          : options?.shouldNotifyPresent,
        onPresent(target) {
          options?.onPresent?.(target);
          onPresent?.(target);
        }
      }),
    ...studioBrushRecipe,
    resources: createBrushResources,
    observers: [layerThumbnailObserver],
    features: [symmetryFeature, perspectiveFeature],
    edits: [placeImageEdit, selectionEdit, fillEdit, gradientEdit, transformEdit, vectorEdit, traceEdit, placeLayersEdit, readPicturesEdit, layerBoundsEdit, layersInBoxEdit, localUndoEdit]
  });
}

/** A live viewer's drawing (storage `live:…`) stays in memory; every other drawing is kept in IndexedDB. */
const liveViewerStorage = createMemoryStorage();
const studioStorage: StorageFactory = (name) =>
  name.startsWith('live:') ? liveViewerStorage(name) : createTileStore(name);
