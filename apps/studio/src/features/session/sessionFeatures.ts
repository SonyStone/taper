import type { PaintSession } from './createPaintSession';

/** Lists the capabilities of an open drawing without opening a drawing or creating a Solid owner. */
export function describePaintFeatures() {
  return [
    {
      id: 'host',
      provides: [
        'setEditor', 'setStage', 'stage', 'setCanvas', 'canvas', 'errors', 'notifications', 'developer', 'size',
        'monitor', 'keepsSmoothness', 'fullscreen', 'recorder', 'palmSettings', 'penHover', 'palm', 'freshTab', 'nativeShell',
        'windows', 'pressureCalibration', 'penPressure', 'restoreRenderer', 'reload'
      ]
    },
    {
      id: 'document',
      provides: [
        'engine', 'connectCanvas', 'takeOverDrawing', 'retryDrawing', 'ready', 'setWorkerEnabled',
        'layerThumbnails', 'symmetry', 'canUpdateSymmetry', 'perspective', 'viewOptions', 'drawingFolder', 'frames',
        'layerFilter', 'live', 'dropped', 'pictures', 'hiddenLayer', 'gallery'
      ]
    },
    {
      id: 'tools',
      provides: [
        'library', 'brushTools', 'settings', 'current', 'tool', 'loaded', 'uploads', 'recentPresets',
        'brushAdjust', 'colorWheel', 'recentColors', 'coolorus', 'mixer', 'colorPicker', 'layerPicker', 'fill', 'gradient',
        'shapes', 'select', 'chosenLayers', 'trace', 'shapeModes', 'strokeBrushes', 'lineArt', 'toolRefusal', 'fonts', 'text', 'quickShape',
        'rememberTools', 'canChangeBrush', 'paintsWithBrush', 'supportsSymmetry', 'masksWithBrush',
        'selectionTool', 'chooseTool', 'choosePreset', 'usePreset', 'toggleTool', 'setColor', 'loadColor'
      ]
    },
    {
      id: 'canvas',
      provides: [
        'camera', 'cursor', 'pointer', 'blockCursor', 'marks', 'selection', 'selectionGuard', 'transform', 'localUndo', 'input',
        'canTouchHistory', 'touchHistory', 'chooseLocalUndo', 'toggleTransform', 'visibleArea', 'boundsCorners'
      ]
    },
    {
      id: 'commands',
      provides: [
        'properties', 'operators', 'createShortcuts', 'borrowTool', 'undo', 'redo', 'brushStudio'
      ]
    },
  ] satisfies { [Id in keyof PaintSession]: {
    id: Id;
    provides: (keyof PaintSession[Id])[];
  } }[keyof PaintSession][];
}
