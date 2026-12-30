import { screenToWorld, type Point, type ViewSize } from '@taperpaint/core/camera';
import { placeImageEdit } from '@taperpaint/core/composition/placeImageEdit';
import { documentOperations } from '@taperpaint/core/operations/document';
import type { PaintCommand } from '@taperpaint/core/protocol';
import { createMemo, type Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { createBrushTools } from '../brush';
import type { createPaintCamera } from '../camera';
import { createDrawingFolder } from '../drawing-folder';
import type { PaintEngine } from '../engine';
import { createFrames } from '../frames';
import { createLayerFilter } from '../layers';
import { createLiveBroadcast, liveRelayUrl } from '../live';
import { createPerspective } from '../perspective';
import type { Selection } from '../selection';
import { createSymmetry } from '../symmetry';
import { createViewOptions } from '../view-options';
import type { EditGate } from './createEditGate';

/**
 * Document- and viewport-coupled feature controllers for one Paint session: paint symmetry, the perspective guide, pixel/blending view
 * options, disk drawing-folder sync, frames, in-view layer filtering, drag-and-drop image placement, and
 * live broadcast. Must be created within a Solid owner.
 */
export function createDocumentFeatures(options: {
  engine: Pick<
    PaintEngine,
    'canEdit' | 'isDrawing' | 'features' | 'send' | 'folder' | 'state' | 'layersInView' | 'liveList' | 'liveRead' | 'storageName'
  >;
  camera: Pick<ReturnType<typeof createPaintCamera>, 'camera' | 'current' | 'navigate'>;
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  selection: Pick<Selection, 'busy' | 'summary'>;
  tools: Pick<ReturnType<typeof createBrushTools>, 'brush'>;
  operate: EditGate['operate'];
  runEdit: EditGate['runEdit'];
  onError: (error: PaintError) => void;
}) {
  const { engine, camera, size, cursor, selection, tools } = options;

  /** Symmetry can change while the engine accepts commands and no selection edit is waiting. */
  const canUpdateSymmetry = () => engine.canEdit() && !selection.busy();

  const symmetry = createSymmetry({
    features: engine.features,
    canUpdate: canUpdateSymmetry,
    send: configureFeature
  });

  const perspective = createPerspective({
    features: engine.features,
    canUpdate: canUpdateSymmetry,
    send: configureFeature,
    view: () => {
      const { x, y } = camera.current();
      return { center: { x, y }, ...visibleAreaOf(camera.current(), size()) };
    }
  });

  const viewOptions = createViewOptions({ ready: engine.canEdit, send: engine.send });

  const drawingFolder = createDrawingFolder({
    status: engine.folder,
    storageName: engine.storageName,
    onError: options.onError
  });

  const frames = createFrames({
    state: engine.state,
    canUpdate: canUpdateSymmetry,
    change: (action, requestId) => options.operate({ id: documentOperations.layer.id, params: action }, requestId),
    navigate: camera.navigate,
    camera: camera.camera,
    size,
    selection: () => boundsCorners(selection.summary().bounds) ?? []
  });

  const layerFilter = createLayerFilter({
    layers: () => engine.state().layers,
    activeId: () => engine.state().activeId,
    // In a frame, its layers; otherwise those in view.
    inView: () => frames.activeLayers() ?? engine.layersInView(),
    camera: camera.camera
  });

  const layerRevision = createMemo(() => engine.state().layerRevision);
  const live = createLiveBroadcast({
    url: liveRelayUrl(location, import.meta.env.DEV),
    list: engine.liveList,
    read: engine.liveRead,
    layerRevision,
    camera: camera.camera,
    size,
    pointer: () => {
      const point = cursor();
      return point && { point: screenToWorld(point, camera.current(), size()), contact: engine.isDrawing() };
    },
    brushSize: () => tools.brush().size,
    ready: engine.canEdit
  });

  return {
    symmetry,
    perspective,
    viewOptions,
    drawingFolder,
    frames,
    layerFilter,
    placeImage,
    live,
    canUpdateSymmetry
  };

  function configureFeature({ feature, command }: Extract<PaintCommand, { type: 'feature' }>) {
    return options.operate({ id: documentOperations.feature.id, params: { feature, command } }, crypto.randomUUID());
  }

  /** Places an image as a named layer centered in the view, with a margin around large images. */
  function placeImage(file: File, requestId: string) {
    const name = file.name.replace(/\.[^.]+$/, '') || 'Image';
    return options.runEdit(placeImageEdit.command({ file, name, ...roomInView(camera.current(), size()) }), requestId);
  }
}

/** Where something new goes: the middle of the view, and how much of it that may take, in document pixels. */
export function roomInView(current: Parameters<typeof screenToWorld>[1], view: Parameters<typeof screenToWorld>[2]) {
  return {
    center: screenToWorld({ x: view.width / 2, y: view.height / 2 }, current, view),
    fit: { width: (view.width * 0.9) / current.zoom, height: (view.height * 0.9) / current.zoom }
  };
}

/** The view's axis-aligned bounding box in document pixels, for tools that cover the viewport (fill, gradient, selection). */
export function visibleAreaOf(
  current: Parameters<typeof screenToWorld>[1],
  view: Parameters<typeof screenToWorld>[2]
) {
  const corners = [
    { x: 0, y: 0 },
    { x: view.width, y: 0 },
    { x: 0, y: view.height },
    { x: view.width, y: view.height }
  ].map((corner) => screenToWorld(corner, current, view));
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** The corners of `bounds`, clockwise from the top-left, as points; `undefined` without bounds. */
export function boundsCorners(bounds: { left: number; top: number; right: number; bottom: number } | undefined) {
  return (
    bounds && [
      { x: bounds.left, y: bounds.top },
      { x: bounds.right, y: bounds.top },
      { x: bounds.right, y: bounds.bottom },
      { x: bounds.left, y: bounds.bottom }
    ]
  );
}
