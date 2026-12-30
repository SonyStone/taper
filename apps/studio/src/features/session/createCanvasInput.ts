import type { Brush } from '@taperpaint/core/brush';
import type { ViewSize, Point } from '@taperpaint/core/camera';
import { documentOperations } from '@taperpaint/core/operations/document';
import { modalEditPolicy, type ActiveModal, type ModalOperation } from '@taperpaint/core/operations/modal';
import { latest, type Accessor } from 'solid-js';
import type { createBrushTools } from '../brush';
import type { createPaintCamera } from '../camera';
import {
  createCanvasInteractionRouter,
  type CanvasAction,
  type CanvasInput,
  type CanvasInteractionRoute
} from '../canvas';
import type { createDeveloperSettings } from '../developer';
import type { PaintEngine } from '../engine';
import type { LocalUndo } from '../local-undo';
import type { OperatorDispatcher, PaintOperatorSession } from '../operators';
import { createStrokeGuide, type Perspective } from '../perspective';
import type { createPressureCalibration } from '../pressure-calibration';
import type { Selection, createSelectionGuard } from '../selection';
import type { Transform } from '../transform';
import type { DeviceGuards } from './createDeviceGuards';
import type { EditGate } from './createEditGate';
import type { SessionTools } from './createSessionTools';

/**
 * Builds the declarative canvas contact router for a Paint session.
 *
 * Priority rules (highest to lowest):
 * 1. `contents` — While the contents of a smart object are being opened or put back, or a file is being opened, pen/mouse
 *    contacts do nothing: they would land in the other drawing.
 * 2. `color-picker` — Armed eyedropper or Alt/Option on color-painting tools samples color even while transforming or
 *    over a hidden layer.
 * 3. `layer-picker` — The next contact after arming it chooses a layer by its paint, also from a hidden layer.
 * 4. `transform` — An active transform consumes non-touch contacts (dragging outside a warp moves it) so tool actions,
 *    Mixer loads and strokes cannot start mid-transform.
 * 5. `trace` — While shapes show in place of the picture they are made of, pen/mouse contacts show the picture and
 *    draw nothing.
 * 6. `hidden-layer` — Non-Alt contacts of the brush, eraser, fill or gradient on a hidden layer, folder or
 *    adjustment show a refusal notice instead of silently dropping them.
 * 7. `mixer` — Mixer Brush Alt/Option or armed canvas-load samples paint into the reservoir. Color-painting tools
 *    never enable it, so it cannot shadow the color picker.
 * 8. `local-undo` — Active local-undo tool claims pen/mouse contacts for mask brushing, lassoing, or tapping ahead of
 *    the fallback paint brush.
 * 9. `fill` — Active fill tool claims non-Alt pen/mouse contacts for bucket fills.
 * 10. `gradient` — Active gradient tool claims non-Alt pen/mouse contacts for gradient drags.
 * 11. `text` — Active text tool, or text being written with the shape tool, claims non-Alt pen/mouse contacts to write.
 * 12. `parallel` — An outline that shows beside shapes claims non-Alt pen/mouse contacts, which lead it.
 *     So do a grid that bends shapes, `bend`, for its points, and `two-lines` for the lines that put shapes in place.
 * 13. `pen` — The pen of the shape tool claims non-Alt pen/mouse contacts to place, pick and move points.
 * 14. `pencil` — The pencil of the shape tool claims non-Alt pen/mouse contacts to draw and cut lines.
 * 15. `line-width` — The widths of the shape tool claim non-Alt pen/mouse contacts to change a line's width.
 * 16. `reshape` — The reshaping of the shape tool claims non-Alt pen/mouse contacts to push outlines.
 * 17. `areas` — The areas of the shape tool claim non-Alt pen/mouse contacts to fill, join and cut what lies between outlines.
 * 18. `shape` — Active shape tool claims non-Alt pen/mouse contacts to draw, select and move shapes.
 *
 * Unmatched contacts fall through in `attachInput` to selection gestures (when `lasso` is active), touch navigation,
 * or standard brush/eraser painting. Brush drag-adjustment (`adjust`) runs ahead of `canvasAction` inside `attachInput`.
 */
export function createSessionCanvasRouter(actions: {
  contents: CanvasAction;
  mixer: CanvasAction;
  colorPicker: CanvasAction;
  layerPicker: CanvasAction;
  transform: CanvasAction;
  trace: CanvasAction;
  hiddenLayer: CanvasAction;
  localUndo: CanvasAction;
  fill: CanvasAction;
  gradient: CanvasAction;
  text: CanvasAction;
  twoLines: CanvasAction;
  bend: CanvasAction;
  parallel: CanvasAction;
  pen: CanvasAction;
  pencil: CanvasAction;
  lineWidth: CanvasAction;
  shapeGradient: CanvasAction;
  reshape: CanvasAction;
  areas: CanvasAction;
  shape: CanvasAction;
}, active: () => ReadonlySet<ActiveModal>) {
  const routes: readonly CanvasInteractionRoute<SessionCanvasRouteId>[] = [
    {
      id: 'contents',
      priority: 'contents and files that are being opened hold every contact that would change a drawing',
      action: actions.contents
    },
    {
      id: 'color-picker',
      priority: 'Alt/Option or armed eyedropper picks color even while transforming or on a hidden layer',
      action: admitted(actions.colorPicker, { modal: 'sample' })
    },
    {
      id: 'layer-picker',
      priority: 'armed layer picker chooses the layer under the contact before the tool or its refusals act',
      action: admitted(actions.layerPicker, { modal: 'edit' })
    },
    {
      id: 'transform',
      priority: 'active transform consumes non-touch contacts before tool actions or strokes',
      action: admitted(actions.transform, { modal: 'transform-contact' })
    },
    {
      id: 'trace',
      priority: 'shapes that show in place of a picture are kept or dropped before anything else is drawn',
      action: admitted(actions.trace, { modal: 'edit' })
    },
    {
      id: 'hidden-layer',
      priority: 'refuses non-Alt contacts of painting tools on a hidden layer, folder or adjustment before they start',
      action: admitted(actions.hiddenLayer, { modal: 'edit' })
    },
    {
      id: 'mixer',
      priority: 'Mixer Brush Alt/Option or armed canvas-load fills the reservoir when no transform or refusal applies',
      action: admitted(actions.mixer, { modal: 'edit' })
    },
    {
      id: 'local-undo',
      priority: 'local-undo brush/lasso/tap claims pen/mouse contacts before the fallback paint brush',
      action: admitted(actions.localUndo, { modal: 'edit' })
    },
    {
      id: 'fill',
      priority: 'bucket fill claims non-Alt pen/mouse contacts while the fill tool is active',
      action: admitted(actions.fill, { modal: 'edit' })
    },
    {
      id: 'gradient',
      priority: 'gradient drag claims non-Alt pen/mouse contacts while the gradient tool is active',
      action: admitted(actions.gradient, { modal: 'edit' })
    },
    {
      id: 'text',
      priority: 'text being written takes the contacts of the shape tool, which would move it',
      action: admitted(actions.text, { modal: 'edit' })
    },
    {
      id: 'two-lines',
      priority: 'the lines that put shapes in place are drawn where the tool would move the shapes',
      action: admitted(actions.twoLines, { modal: 'edit' })
    },
    {
      id: 'bend',
      priority: 'a grid over shapes is dragged by its points until the bend is kept or dropped',
      action: admitted(actions.bend, { modal: 'edit' })
    },
    {
      id: 'parallel',
      priority: 'an outline beside shapes is led by drags until it is kept or dropped',
      action: admitted(actions.parallel, { modal: 'edit' })
    },
    {
      id: 'pen',
      priority: 'the pen of the shape tool works on points where the tool would move and draw shapes',
      action: admitted(actions.pen, { modal: 'edit' })
    },
    {
      id: 'pencil',
      priority: 'the pencil of the shape tool draws and cuts lines where the tool would move and draw shapes',
      action: admitted(actions.pencil, { modal: 'edit' })
    },
    {
      id: 'areas',
      priority: 'the areas of the shape tool take what lies between outlines where the tool would move and draw shapes',
      action: admitted(actions.areas, { modal: 'edit' })
    },
    {
      id: 'line-width',
      priority: 'the widths of the shape tool change lines where the tool would move and draw shapes',
      action: admitted(actions.lineWidth, { modal: 'edit' })
    },
    {
      id: 'reshape',
      priority: 'the reshaping of the shape tool pushes outlines where the tool would move and draw shapes',
      action: admitted(actions.reshape, { modal: 'edit' })
    },
    {
      id: 'shape-gradient',
      priority: 'the gradients of the shape tool paint shapes where the tool would move and draw them',
      action: admitted(actions.shapeGradient, { modal: 'edit' })
    },
    {
      id: 'shape',
      priority: 'shape drags and taps claim non-Alt pen/mouse contacts while the shape tool is active',
      action: admitted(actions.shape, { modal: 'edit' })
    }
  ];

  return createCanvasInteractionRouter(routes);

  function admitted(action: CanvasAction, operation: ModalOperation): CanvasAction {
    return {
      ...action,
      enabled: (event) => modalEditPolicy(operation, active()).action === 'allow' && action.enabled(event)
    };
  }
}

/** Named canvas interaction routes handled by {@link createSessionCanvasRouter}. */
export type SessionCanvasRouteId =
  | 'contents'
  | 'color-picker'
  | 'layer-picker'
  | 'transform'
  | 'trace'
  | 'hidden-layer'
  | 'mixer'
  | 'local-undo'
  | 'fill'
  | 'gradient'
  | 'text'
  | 'two-lines'
  | 'bend'
  | 'parallel'
  | 'pen'
  | 'pencil'
  | 'line-width'
  | 'reshape'
  | 'shape-gradient'
  | 'areas'
  | 'shape';

/**
 * Builds the `canvasInput` factory for `PaintStage` / `PaintCanvas`, applying developer latency switches, device
 * pressure calibration, the declarative interaction router, and default two-/three-finger undo/redo touch gestures.
 */
export function createCanvasInput(options: {
  camera: Pick<ReturnType<typeof createPaintCamera>, 'current' | 'navigate'>;
  size: Accessor<ViewSize>;
  tools: Pick<ReturnType<typeof createBrushTools>, 'brush' | 'eraser' | 'tool'>;
  engine: Pick<PaintEngine, 'canEdit' | 'switchingContents' | 'opening'>;
  selection: Pick<Selection, 'begin' | 'move' | 'end' | 'cancel'>;
  selectionGuard?: Pick<ReturnType<typeof createSelectionGuard>, 'observe'>;
  transform: Pick<Transform, 'canvasAction'>;
  localUndo: Pick<LocalUndo, 'canvasAction'>;
  toolset: Pick<
    SessionTools,
    'uploads' | 'colorPicker' | 'layerPicker' | 'hiddenLayer' | 'mixer' | 'fill' | 'gradient' | 'shapes' | 'trace' | 'twoLines' | 'bend' | 'parallel' | 'pen' | 'pencil' | 'lineWidth' | 'reshape' | 'shapeGradient' | 'areas' | 'text' | 'brushAdjust' | 'quickShape'
  >;
  guards: Pick<DeviceGuards, 'warmup' | 'inkTrail'>;
  developer: Pick<ReturnType<typeof createDeveloperSettings>, 'showPenCursor' | 'markRawReceived' | 'predictStrokes'>;
  pressureCalibration: Pick<ReturnType<typeof createPressureCalibration>, 'mapPressure'>;
  editGate: Pick<EditGate, 'edit' | 'active'>;
  touchHistory: (fingers: number) => void;
  /** The drawing's perspective guide, which strokes follow; see `createStrokeGuide`. */
  perspective: () => Perspective;
  setCursor: (point: Point | undefined) => void;
  /** Receives the color of every stroke that lays one down, at its first contact. */
  painted?: (color: string) => void;
  /** Receives the brush of every stroke, at its first contact. */
  begun?: (brush: Brush) => void;
}) {
  const {
    camera,
    size,
    tools,
    engine,
    selection,
    selectionGuard,
    transform,
    localUndo,
    toolset,
    guards,
    developer,
    pressureCalibration,
    editGate,
    setCursor
  } = options;

  /**
   * The canvas input of this session for `PaintCanvas`, with the pen latency switches of Developer and the device's
   * pressure calibration applied. Two- and three-finger taps undo and redo unless `extra` replaces the touch gestures.
   * `extra.tapCloses` keeps a tap that puts a variant's menu away from painting.
   */
  return function canvasInput(
    extra: Pick<CanvasInput, 'touchGestures' | 'tapCloses'> = {}
  ): CanvasInput {
    const strokeGuide = createStrokeGuide({
      perspective: options.perspective,
      send(command) {
        if (command.type === 'begin') {
          if (command.brush.tool === 'brush') {
            options.painted?.(command.brush.color);
          }

          options.begun?.(command.brush);
        }

        selectionGuard?.observe(command);
        editGate.edit(command);
      }
    });
    const { hold, delay } = toolset.quickShape.strokeHold;

    return {
      camera: camera.current,
      size,
      brush: tools.brush,
      eraser: tools.eraser,
      ready: () => engine.canEdit() && !editGate.active().has('selectionEdit') && !toolset.uploads.isBusy(),
      navigate: camera.navigate,
      send(command) {
        switch (command.type) {
          case 'begin':
          case 'samples':
          case 'end':
            strokeGuide.guide(command);
        }
      },
      cursor: setCursor,
      showPenCursor: developer.showPenCursor,
      rawUpdate: developer.markRawReceived,
      mapPressure: pressureCalibration.mapPressure,
      predict: developer.predictStrokes,
      hover: guards.warmup.hover,
      // The system draws its trail at the pen, off the line a guided stroke keeps to.
      drawn: (event, brush) => (strokeGuide.guiding() ? guards.inkTrail.withheld(event) : guards.inkTrail.drawn(event, brush)),
      withheld: guards.inkTrail.withheld,
      canvasAction: createSessionCanvasRouter({
        contents: { enabled: ({ pointerType }) => pointerType !== 'touch' && (!!engine.switchingContents() || engine.opening()), run: () => {} },
        mixer: toolset.mixer.canvasAction,
        colorPicker: toolset.colorPicker.canvasAction,
        layerPicker: toolset.layerPicker.canvasAction,
        transform: transform.canvasAction,
        trace: toolset.trace.canvasAction,
        hiddenLayer: toolset.hiddenLayer.canvasAction,
        localUndo: localUndo.canvasAction,
        fill: toolset.fill.canvasAction,
        gradient: toolset.gradient.canvasAction,
        text: toolset.text.canvasAction,
        twoLines: toolset.twoLines.canvasAction,
        bend: toolset.bend.canvasAction,
        parallel: toolset.parallel.canvasAction,
        pen: toolset.pen.canvasAction,
        pencil: toolset.pencil.canvasAction,
        lineWidth: toolset.lineWidth.canvasAction,
        shapeGradient: toolset.shapeGradient.canvasAction,
        reshape: toolset.reshape.canvasAction,
        areas: toolset.areas.canvasAction,
        shape: toolset.shapes.canvasAction
      }, editGate.active),
      adjust: toolset.brushAdjust.adjust,
      // A guided stroke is a straight line already, and not where the hand drew it.
      strokeHold: { delay, hold: (samples) => (strokeGuide.guiding() ? undefined : hold(samples)) },
      touchGestures: extra.touchGestures ?? { tap: options.touchHistory },
      tapCloses: extra.tapCloses,
      selection: {
        enabled: () => tools.tool() === 'lasso',
        begin: selection.begin,
        move: selection.move,
        end: selection.end,
        cancel: selection.cancel
      }
    };
  };
}

/** Runs a two- or three-finger history command after the modal gate admits it. */
export function createTouchHistory(
  engine: Pick<PaintEngine, 'state'>,
  editGate: Pick<EditGate, 'canTapHistory'>,
  operators: OperatorDispatcher<PaintOperatorSession>
) {
  const canTouchHistory = (fingers: number) => {
    const state = latest(engine.state);
    return (fingers === 2 && editGate.canTapHistory(2, state.canUndo)) ||
      (fingers === 3 && editGate.canTapHistory(3, state.canRedo));
  };
  const touchHistory = (fingers: number, onCommitted?: () => void) => {
    if (!canTouchHistory(fingers)) {
      return false;
    }

    const operator = fingers === 2 ? documentOperations.undo.id : documentOperations.redo.id;
    void Promise.resolve(operators.dispatch(operator, undefined, { source: 'touch' })).then((outcome) => {
      if (outcome.status === 'committed') {
        onCommitted?.();
      }
    });
    return true;
  };
  return { touchHistory, canTouchHistory };
}
