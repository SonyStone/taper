import { worldToScreen, type Point, type ViewSize } from '@taperpaint/core/camera';
import { documentOperations } from '@taperpaint/core/operations/document';
import { createMemo, For, Show, untrack } from 'solid-js';
import { placesShapes } from '../../shared/paintTools';
import { FillPanel } from '../fill';
import { GradientPanel } from '../gradient';
import { LineArtPicker } from '../line-art';
import { PictureBar } from '../pictures';
import { SelectionActions } from '../selection';
import { shapeModes } from '../shape-modes';
import { ShapeBar } from '../shapes';
import { TextToolControls } from '../text';
import { TraceBar } from '../trace';
import type { PaintSession } from './createPaintSession';

/**
 * The bars over the canvas for what the tools work on: the framed picture in view, a selection, shapes and text. There is
 * one at a time, and none while something is transformed, which has its own.
 */
export function StageBars(props: {
  session: PaintSession;
  /** Canvas space free of docks and notices. */
  area: ViewSize & { left: number };
  /** Whether a picture may have its bar; the caller has handles in its place while its frame is changed. */
  pictures: boolean;
  /** Receives the bar of shapes and text, whose height other things keep clear of. */
  onShapeBar: (element: HTMLElement) => void;
}) {
  const session = untrack(() => props.session);
  const { transform } = session.canvas;
  const { shapes, text, trace, tool, selectionTool, lineArt } = session.tools;
  const { operators } = session.commands;
  const dispatch = (id: string, params?: unknown) => void operators.dispatch(id, params, { source: 'session' });
  const toScreen = (point: Point) => worldToScreen(point, session.canvas.camera.camera(), session.host.size());

  /** The lowest layer of a frame that has pixels: the picture that was opened in it. */
  const pictureLayer = (frame: string) =>
    session.document.engine.state().nodes.find((node) => node.parentId === frame && node.kind === 'raster' && !node.shapes && node.tileCount > 0)?.id;
  /** Runs `id`, or undefined where the device cannot. */
  const command = (id: string) => (operators.canRun(id) ? () => dispatch(id) : undefined);

  /** The text being written, which the bar of shapes then is about. */
  const writing = () => text.view();
  const look = createMemo(() => {
    const written = writing();
    // It has the color of the selected letters, or of those typed next.
    return shapes.look(written && { ...written.shape, fill: written.look.fill ?? undefined });
  });

  return (
    <>
      <Show when={props.pictures && !selectionTool() && !transform.active() && !trace.view() && session.document.pictures.opened()}>
        {(frame) => (
          <PictureBar
            frame={frame()}
            toScreen={toScreen}
            size={props.area}
            onShare={command('file.sharePicture')}
            onCopy={command('file.copyPicture')}
            onTrace={pictureLayer(frame().id) ? () => dispatch('trace.start', { id: pictureLayer(frame().id) }) : undefined}
            onSave={() => dispatch('file.exportPng')}
            onClose={() => dispatch('file.closePicture')}
          />
        )}
      </Show>
      <Show when={trace.view()}>
        {(view) => <TraceBar view={view()} area={props.area} onPreview={(look) => void trace.update(look)} dispatch={dispatch} />}
      </Show>
      <For each={session.tools.shapeModes}>
        {(mode) => (
          <Show when={!trace.view() && mode.hidesBar()}>
            <mode.Bar area={props.area} toScreen={toScreen} dispatch={dispatch} />
          </Show>
        )}
      </For>
      <Show when={(tool() !== 'select' || shapes.chosen().length > 0) && placesShapes(tool()) && !transform.active() && !trace.view() && !session.tools.shapeModes.some((mode) => mode.hidesBar())}>
        <ShapeBar
          ref={props.onShapeBar}
          label={tool() === 'text' ? 'Text' : 'Shapes'}
          shapes={shapes}
          dispatch={dispatch}
          kind={tool() !== 'text' && !writing() ? shapes.settings().kind : undefined}
          look={look()}
          color={session.tools.current().color}
          paints={(tool() === 'shape' && !session.tools.shapeModes.some((mode) => mode.hidesPaint())) || !!writing() || shapes.chosen().length > 0}
          selected={writing() ? 0 : shapes.chosen().length}
          picksSeveral={shapes.settings().kind === 'select' || session.tools.shapeModes.some((mode) => mode.picksSeveral())}
          area={props.area}
          onStyle={(style) => void (writing() ? text.paint(style) : shapes.style(style))}
          onPreview={(style) => {
            if (writing()) {
              text.paint(style, false);
            } else {
              void (style ? shapes.style(style, false) : shapes.revert());
            }
          }}
          brushes={session.tools.strokeBrushes.choices()}
          drawings={<LineArtPicker lineArt={lineArt} art={look().art} dispatch={dispatch} />}
          canMakeDrawing={!writing() && lineArt.canMake()}
          onMakeDrawing={async () => {
            const before = lineArt.choices()[0];
            await operators.dispatch('shape.makeLineArt', undefined, { source: 'session' });
            const made = lineArt.choices()[0];
            return made === before ? undefined : made?.name;
          }}
          modes={shapeModes}
        >
          <For each={session.tools.shapeModes}>
            {(mode) => <mode.Controls area={props.area} toScreen={toScreen} dispatch={dispatch} />}
          </For>
          <TextToolControls text={text} fonts={session.tools.fonts} shapes={shapes} active={tool() === 'text'} dispatch={dispatch} />
        </ShapeBar>
      </Show>
      <Show when={!transform.active() && selectionTool()}>
        {(tool) => <SelectionBar session={session} tool={tool()} area={props.area} toScreen={toScreen} dispatch={dispatch} />}
      </Show>
    </>
  );
}

/** The actions of the selection, with the settings of the fill or the gradient while that works inside of it. */
function SelectionBar(props: {
  session: PaintSession;
  tool: NonNullable<ReturnType<PaintSession['tools']['selectionTool']>>;
  area: ViewSize & { left: number };
  toScreen: (point: Point) => Point;
  dispatch: (operator: string, params?: unknown) => void;
}) {
  const session = untrack(() => props.session);
  const { selection, boundsCorners } = session.canvas;
  /** The layer pieces were copied from, while deleting it leaves something. */
  const source = createMemo(() => {
    const id = selection.source();
    const layer = session.document.engine.state().layers.find((layer) => layer.id === id);
    return layer && session.commands.operators.canRun('layer.delete', { id })
      ? { name: layer.name, onDelete: () => props.dispatch('layer.delete', { id }) }
      : undefined;
  });

  return (
    <SelectionActions
      outline={boundsCorners(selection.summary().bounds)?.map(props.toScreen)}
      selected={selection.selected() && !selection.drawing()}
      size={props.area}
      disabled={!session.document.ready() || selection.drawing()}
      busy={selection.busy()}
      hasClipboard={selection.hasClipboard()}
      source={source()}
      onAction={(action) => props.dispatch(documentOperations.selectionPixels.id, { action })}
      onTransform={() => void session.canvas.toggleTransform()}
      onDeselect={() => props.dispatch('selection.deselect')}
      onSelectAll={() => props.dispatch('selection.selectAll')}
      onInvert={() => props.dispatch('selection.invert')}
      onFeather={(radius) => props.dispatch('selection.feather', { radius })}
      selectionTool={selection.tool()}
      onSelectionTool={(tool) => props.dispatch('selection.setTool', { tool })}
      mode={selection.mode()}
      onMode={(mode) => props.dispatch('selection.setMode', { mode })}
      wand={selection.wand()}
      onWand={(patch) => props.dispatch('selection.configureWand', patch)}
      tool={props.tool}
      framed={session.document.frames.activeFrame() !== undefined}
      onTool={(tool) => void session.tools.chooseTool(tool)}
      onFillSelection={() => props.dispatch('selection.fill')}
      toolOptions={
        props.tool === 'fill'
          ? {
              label: 'Fill options',
              render: () => <FillPanel compact settings={session.tools.fill.settings()} onChange={(patch) => props.dispatch('fill.configure', patch)} />
            }
          : props.tool === 'gradient'
            ? {
                label: 'Gradient options',
                render: () => (
                  <GradientPanel
                    compact
                    settings={session.tools.gradient.settings()}
                    colors={{ foreground: session.tools.current().color, background: session.tools.current().backgroundColor ?? '#ffffff' }}
                    onChange={(patch) => props.dispatch('gradient.configure', patch)}
                  />
                )
              }
            : undefined
      }
    />
  );
}
