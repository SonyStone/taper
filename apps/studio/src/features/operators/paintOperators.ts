import type { PaintPropertyOwners } from '../properties';
import { shapeModes } from '../shape-modes';
import { chosenLayersOperators, type ChosenLayersOperatorContext } from '../layers';
import { lineArtOperators, type LineArtOperatorContext } from '../line-art';
import { shapeOperators, type ShapeModeContext, type ShapeOperatorContext } from '../shapes';
import { strokeBrushOperators, type StrokeBrushOperatorContext } from '../stroke-layers';
import { smoothnessOperators, type SmoothnessOperatorContext } from '../smoothness';
import { textOperators, type TextOperatorContext } from '../text';
import { traceOperators, type TraceOperatorContext } from '../trace';
import type { AnyOperator } from '../../shared/operators/defineOperator';
import { createBrushOperators, type BrushOperatorContext } from './brushOperators';
import { createCameraOperators, type CameraOperatorContext } from './cameraOperators';
import { createColorOperators, type ColorOperatorContext } from './colorOperators';
import { createFeatureOperators, type FeatureOperatorContext } from './featureOperators';
import { createFileOperators, type FileOperatorContext } from './fileOperators';
import { createGalleryOperators, type GalleryOperatorContext } from './galleryOperators';
import { createLayerOperators, type LayerOperatorContext } from './layerOperators';
import { createPreferenceOperators, type PreferenceOperatorContext } from './preferenceOperators';
import { createPreviewOperators, type PreviewOperatorContext } from './previewOperators';
import { createSessionOperators, type SessionOperatorContext } from './sessionOperators';
import { createToolOperators, type ToolOperatorContext } from './toolOperators';

export { paintToolSchema, toggleToolSchema, selectionToolSchema } from './toolOperators';
export { sessionWindowSchema, faceModeSchema } from './preferenceOperators';
export { pressureCurveSchema } from '../properties';

/** Only the composition root needs all operator families and property owners together. */
export type PaintOperatorSession = PaintPropertyOwners &
  ToolOperatorContext &
  ShapeOperatorContext &
  ShapeModeContext &
  StrokeBrushOperatorContext &
  LineArtOperatorContext &
  TraceOperatorContext &
  TextOperatorContext &
  SmoothnessOperatorContext &
  LayerOperatorContext &
  ChosenLayersOperatorContext &
  BrushOperatorContext &
  ColorOperatorContext &
  CameraOperatorContext &
  FeatureOperatorContext &
  PreviewOperatorContext &
  FileOperatorContext &
  GalleryOperatorContext &
  SessionOperatorContext &
  PreferenceOperatorContext;

/** Preserves the public order used by shortcuts, discovery and seeded replay. */
export function createPaintOperators(): readonly AnyOperator<PaintOperatorSession>[] {
  return [
    ...createToolOperators(),
    ...shapeOperators,
    ...shapeModes.flatMap(({ operators }) => operators),
    ...strokeBrushOperators,
    ...lineArtOperators,
    ...traceOperators,
    ...textOperators,
    ...createLayerOperators(),
    ...chosenLayersOperators,
    ...createBrushOperators(),
    ...createColorOperators(),
    ...createCameraOperators(),
    ...createFeatureOperators(),
    ...createPreviewOperators(),
    ...createFileOperators(),
    ...createGalleryOperators(),
    ...createSessionOperators(),
    ...createPreferenceOperators(),
    ...smoothnessOperators
  ];
}
