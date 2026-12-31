// The shape tool: shapes of vector layers, drawn, chosen and changed on the canvas.
export { alignedAtLeast, alignments, movedBeside, orderSteps, type Alignment, type OrderStep } from './arrangeShapes';
export { areaPath, areaShape, bandArea, combinations, evenOddArea, lineOf, openLineOf, withSmooth, type Combination } from './combineShapes';
export * from './createShapes';
export { outlined, outlinedParts, type Outlined } from './outlineShapes';
export * from './ShapeBar';
export { defineShapeMode, type OpenShapeMode, type ShapeMode, type ShapeModeContext, type ShapeModeHost, type ShapeModePlace } from './shapeMode';
export * from './ShapeOverlay';
export * from './ShapeSwatch';
export * from './vectorEdit';
export { boxPoint, onEighth, type ShapeHandle } from './shapeDrag';
export { shapeOperators, type ShapeOperatorContext } from './shapeOperators';
