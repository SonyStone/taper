import { panCamera, screenToWorld, worldToScreen } from '@taperpaint/core/camera';
import type { JSX } from '@solidjs/web';
import { Show, untrack } from 'solid-js';
import { placesShapes } from '../../shared/paintTools';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { BrushAdjustHud } from '../brush';
import { BrushCursor, CanvasDebug, PaintCanvas } from '../canvas';
import { ColorPickerLoupe } from '../color';
import { PointerIndicator } from '../developer';
import { FrameGuides } from '../frames';
import { GradientPreview } from '../gradient';
import { LocalUndoOverlay } from '../local-undo';
import { PalmRejectionDebug } from '../palm-rejection';
import { PerformancePanel } from '../performance';
import { QuickShapeHint } from '../quickshape';
import { selectionClipPath } from '../selection';
import { LineWidthOverlay } from '../line-width';
import { CleanBar, PenBar, PenOverlay } from '../pen';
import { PencilOverlay } from '../pencil';
import { BendOverlay } from '../bend';
import { TwoLinesOverlay } from '../two-lines';
import { AreasOverlay } from '../areas';
import { ReshapeOverlay } from '../reshape';
import { ShapeGradientOverlay } from '../shape-gradient';
import { ShapeOverlay } from '../shapes';
import { SymmetryGuide } from '../symmetry';
import { TextOverlay } from '../text';
import { PerspectiveGuide } from '../perspective';
import { TransformOverlay } from '../transform';
import type { PaintSession } from './createPaintSession';
import styles from './PaintEditor.module.css';
import { SessionWindows } from './SessionWindows';

/**
 * The element holding a whole Paint variant: a full-window box that keeps browser page gestures, text selection and
 * iOS callouts off the editor. Fullscreen and the pointer type attribute apply to it. The variant adds its own look
 * with `class`. The session's open windows float over the variant's UI (see `SessionWindows`), unless `windows` is
 * false: then the variant places them itself, such as inside the card a side menu pushes aside.
 */
export function PaintEditor(props: {
  session: PaintSession;
  class?: string;
  /** Whether the editor shows the session's windows over the variant's UI; true by default. */
  windows?: boolean;
  /** Inline style for the variant's own look, such as custom properties its stylesheet reads. */
  style?: JSX.HTMLAttributes<HTMLDivElement>['style'];
  children: JSX.Element;
}) {
  return (
    <div ref={props.session.host.setEditor} class={`${styles.editor} ${props.class ?? ''}`} style={props.style}>
      {props.children}
      <Show when={props.session.host.developer.pointerDebug()}>
        <PointerIndicator />
      </Show>
      <Show when={props.windows ?? true}>
        <SessionWindows session={props.session} />
      </Show>
    </div>
  );
}

/**
 * The drawing workspace: the canvas filling it, with the session's input, and the overlays passed as children over
 * it. Its size is the view size. Files dropped on it are placed on the drawing or opened; see `createDroppedFiles`.
 */
export function PaintStage(props: {
  session: PaintSession;
  /** Variant-specific canvas input; see `PaintSession.canvas.input`. Read once. */
  input?: Parameters<PaintSession['canvas']['input']>[0];
  class?: string;
  children?: JSX.Element;
}) {
  const session = untrack(() => props.session);
  const input = session.canvas.input(untrack(() => props.input));
  const { engine, dropped } = session.document;
  const { mixer, colorPicker, layerPicker, tool } = session.tools;

  return (
    <main
      ref={[session.host.setStage, dropped.ref]}
      class={`${styles.stage} ${props.class ?? ''}`}
      aria-label="Drawing workspace"
      data-picking={mixer.picking() || colorPicker.armed() || layerPicker.armed()}
      data-dropping={dropped.isOver()}
    >
      <Show when={engine.session()} keyed>
        {(running) => (
          <PaintCanvas
            connect={(element) => session.document.connectCanvas(element, running.mode)}
            input={input}
            crosshair={
              tool() === 'lasso' ||
              tool() === 'fill' ||
              tool() === 'gradient' ||
              placesShapes(tool()) ||
              (tool() === 'local-undo' && !session.tools.masksWithBrush())
            }
            ref={session.host.setCanvas}
          />
        )}
      </Show>
      {props.children}
    </main>
  );
}

/** Frame outlines, the perspective guide and the symmetry axes, which the canvas draws under every other overlay. */
export function StageGuides(props: { session: PaintSession }) {
  const { marks } = untrack(() => props.session).canvas;

  return (
    <>
      <FrameGuides
        frames={props.session.document.frames.frames()}
        activeId={props.session.document.frames.activeFrame()?.id}
        draw={marks}
      />
      <PerspectiveGuide
        perspective={props.session.document.perspective.perspective()}
        camera={props.session.canvas.camera.camera()}
        size={props.session.host.size()}
        active={props.session.tools.paintsWithBrush()}
        draw={marks}
      />
      <SymmetryGuide
        symmetry={props.session.document.symmetry.symmetry()}
        camera={props.session.canvas.camera.camera()}
        size={props.session.host.size()}
        active={props.session.tools.supportsSymmetry()}
        draw={marks}
      />
    </>
  );
}

/**
 * Overlays of work in progress on the canvas: the brush size and opacity HUD while adjusting, the transform box, the
 * brush cursor, the local undo's area and mask brush cursor, the color picker loupe, the gradient preview, the
 * handles of the selected shape, the points of its path with the bar next to them, the caret of text being written, the Mixer
 * Brush pick hint and the name of the shape a held stroke became.
 */
export function StageOverlays(props: {
  /** Canvas space available for transform actions, excluding docks and notices. */
  actionArea?: { left: number; width: number; height: number };
  /** CSS pixels the bar of shapes and text is high, at the bottom of that space. */
  shapeBarHeight?: number;
  session: PaintSession;
  /** Shows the brush cursor where the pointer hovers; true by default. A variant hides it while a press would not draw. */
  cursor?: boolean;
}) {
  const session = untrack(() => props.session);
  const { camera, transform, selection, localUndo, marks } = session.canvas;
  const { size } = session.host;
  const { areas, bend, current: brush, colorPicker, gradient, lineWidth, mixer, pen, pencil, quickShape, reshape, shapeGradient, shapes, text, twoLines } = session.tools;
  const toScreen = (point: { x: number; y: number }) => worldToScreen(point, camera.camera(), size());
  const toDocument = (point: { x: number; y: number }) => screenToWorld(point, camera.current(), size());
  /** What the bar of the text tool leaves free. */
  const writingArea = () => {
    const area = props.actionArea ?? { left: 0, ...size() };
    return { ...area, height: placeAtBottom(area, props.shapeBarHeight).top };
  };
  const dispatch = (id: string, params?: unknown) => session.commands.operators.dispatch(id, params, { source: 'session' });

  return (
    <>
      <Show when={session.tools.brushAdjust.anchor()}>
        {(anchor) => (
          <BrushAdjustHud
            anchor={anchor()}
            size={brush().size}
            strength={session.tools.brushAdjust.strength()}
            color={brush().color}
            zoom={camera.camera().zoom}
          />
        )}
      </Show>
      <Show when={transform.bounds()}>
        {(bounds) => (
          <TransformOverlay
            bounds={bounds()}
            box={transform.box()}
            shapes={transform.shapes()}
            smartObject={transform.smartObject()}
            settings={transform.settings()}
            size={props.actionArea ?? size()}
            toScreen={toScreen}
            toDocument={toDocument}
            onChange={(box) => dispatch('transform.editPreview', { action: 'box', box })}
            onSettings={(patch) => dispatch('transform.editPreview', { action: 'settings', patch })}
            onFlip={(axis) => dispatch('transform.editPreview', { action: 'flip', axis })}
            onRotate={() => dispatch('transform.editPreview', { action: 'rotate' })}
            onDistort={(on) => dispatch('transform.editPreview', { action: 'distort', on })}
            onWarp={(on) => dispatch('transform.editPreview', { action: 'warp', on })}
            onWarpGrid={(cells) => dispatch('transform.editPreview', { action: 'warp-grid', cells })}
            onStamp={() => dispatch('transform.stamp')}
            onReset={() => dispatch('transform.reset')}
            onCancel={() => dispatch('transform.cancel')}
            onDone={() => dispatch('transform.confirm')}
            onFingers={(presses) => presses.forEach((press) => pressDrawing(session.host.canvas(), press))}
            draw={marks}
          />
        )}
      </Show>
      <Show
        when={
          (props.cursor ?? true) &&
          session.document.ready() &&
          session.tools.paintsWithBrush() &&
          !transform.active() &&
          !colorPicker.preview() &&
          session.canvas.cursor()
        }
      >
        {(point) => <BrushCursor point={point()} size={session.canvas.cursorSize()} square={session.canvas.blockCursor()} />}
      </Show>
      <Show when={(props.cursor ?? true) && session.document.ready() && session.tools.masksWithBrush() && session.canvas.cursor()}>
        {(point) => (
          <BrushCursor
            point={point()}
            size={Math.max(2, localUndo.settings().size * camera.camera().zoom)}
            square={false}
          />
        )}
      </Show>
      <Show when={session.tools.tool() === 'local-undo'}>
        <LocalUndoOverlay
          outline={localUndo.shown()?.outline}
          gesture={localUndo.gesture()}
          toScreen={toScreen}
          zoom={camera.camera().zoom}
          size={size()}
          draw={marks}
        />
      </Show>
      <Show when={colorPicker.preview()}>{(preview) => <ColorPickerLoupe preview={preview()} />}</Show>
      <Show when={gradient.preview()}>
        {(command) => (
          <GradientPreview
            command={command()}
            toScreen={toScreen}
            size={size()}
            clip={selectionClipPath(selection.summary(), toScreen, size())}
          />
        )}
      </Show>
      <Show when={placesShapes(session.tools.tool()) && !transform.active()}>
        <ShapeOverlay
          // With the text tool a shape is there to be written on, and its handles would be in the way.
          shape={text.view() || text.lineOffer() === 'write' || bend.view() || twoLines.view() || pen.works() || pencil.view() || lineWidth.works() || reshape.view() || shapeGradient.works() || areas.view() ? undefined : shapes.framed()}
          members={shapes.chosen()}
          box={shapes.box()}
          guides={shapes.guides()}
          drawing={shapes.drawing()}
          toScreen={toScreen}
          toDocument={toDocument}
          scale={camera.camera().zoom}
          onDrag={shapes.dragHandle}
          draw={marks}
        />
        <TwoLinesOverlay view={twoLines.view()} draw={marks} />
        <BendOverlay view={bend.view()} draw={marks} />
        <ReshapeOverlay view={reshape.view()} draw={marks} />
        <AreasOverlay view={areas.view()} draw={marks} />
        <ShapeGradientOverlay view={shapeGradient.view()} draw={marks} />
        <LineWidthOverlay view={lineWidth.view()} draw={marks} />
        <PencilOverlay view={pencil.view()} draw={marks} />
        <PenOverlay view={pen.view()} scale={camera.camera().zoom} draw={marks} />
        <Show when={pen.picked()}>
          {(picked) => (
            <PenBar
              picked={picked()}
              slides={pen.slides()}
              comb={shapes.settings().comb}
              toScreen={toScreen}
              area={writingArea()}
              onKind={(kind) => dispatch('pen.setKind', { kind })}
              onSlides={(on) => dispatch('pen.setSlides', { on })}
              onComb={(comb) => dispatch('shape.configure', { comb })}
              onCorner={(patch, keep) => {
                if (keep) {
                  dispatch('pen.setCorner', patch);
                } else if (patch) {
                  pen.corner(patch, false);
                } else {
                  void pen.revert();
                }
              }}
              onClean={() => dispatch('pen.clean')}
              onRemove={() => dispatch('pen.delete')}
            />
          )}
        </Show>
        <Show when={pen.cleaning()}>
          {(cleaning) => (
            <CleanBar
              cleaning={cleaning()}
              toScreen={toScreen}
              area={writingArea()}
              onStrength={(strength) => pen.setCleaning(strength)}
              onBrush={(on) => dispatch('pen.setCleanBrush', { on })}
              onKeep={() => dispatch('pen.finish')}
              onDrop={() => dispatch('pen.release')}
            />
          )}
        </Show>
        <TextOverlay
          view={text.view()}
          target={text.target()}
          frame={text.frame()}
          editor={text.editor}
          toScreen={toScreen}
          area={writingArea()}
          onReveal={(delta) => camera.navigate(panCamera(camera.current(), size(), delta))}
          draw={marks}
        />
      </Show>
      <Show when={mixer.picking()}>
        <StageHint role="status">Tap the canvas to load paint. Escape to cancel.</StageHint>
      </Show>
      <Show when={quickShape.hint()}>{(hint) => <QuickShapeHint hint={hint()} />}</Show>
    </>
  );
}

/**
 * The palm rejection zone with tile and paging diagnostics, and the frame-cost panel, each while turned on in the
 * developer settings.
 */
export function StageDiagnostics(props: { session: PaintSession }) {
  const session = untrack(() => props.session);
  const { developer, size, monitor, palm } = session.host;
  const { engine } = session.document;
  const { camera } = session.canvas;

  return (
    <>
      <Show when={developer.debug()}>
        {(_shown) => {
          engine.subscribeTelemetry();
          return (
            <>
              <PalmRejectionDebug palm={palm} />
              <CanvasDebug
                tiles={engine.debugTiles()}
                paging={engine.paging()}
                camera={camera.camera()}
                size={size()}
                document={engine.state()}
                gpuBytes={engine.metrics().gpu}
              />
            </>
          );
        }}
      </Show>
      <Show when={developer.performanceMonitor()}>
        <PerformancePanel samples={monitor.samples()} idle={monitor.idle()} />
      </Show>
    </>
  );
}

/** A quiet line of text in the middle of the canvas that lets every contact through. */
export function StageHint(props: { role?: 'status'; children: JSX.Element }) {
  return (
    <div class={styles.hint} role={props.role}>
      <p>{props.children}</p>
    </div>
  );
}

/** Gives the drawing a finger's press that landed on something over it; the finger's events then go to the drawing. */
function pressDrawing(canvas: HTMLCanvasElement | undefined, press: PointerEvent) {
  const { clientX, clientY, pointerId, pointerType, isPrimary, pressure } = press;
  canvas?.dispatchEvent(
    new PointerEvent('pointerdown', {
      clientX, clientY, pointerId, pointerType, isPrimary, pressure, button: 0, buttons: 1, bubbles: true, cancelable: true
    })
  );
}
