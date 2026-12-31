import type { JSX } from '@solidjs/web';
import type { Point, ViewSize } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import type { attachInput } from '@taperpaint/core/input';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import type { z } from 'zod';
import type { PaintError } from '../../shared/errors';
import { defineOperator, type AnyOperator, type OperatorDefinition } from '../../shared/operators/defineOperator';
import type { PaintTool } from '../../shared/paintTools';
import type { SketchIconName } from '../../shared/ui/SketchIcon';
import type { Shapes, ShapeSettings, VectorLayerView } from './createShapes';
import type { VectorCommand } from './vectorEdit';

/**
 * Defines a mode of the shape tool: something the tool does in place of taking hold of shapes, such as drawing with a pen
 * or bending by a grid. A mode says all about itself here, and is on once it is in the list of the `shape-modes` feature:
 * its commands, keys, contacts of the canvas, marks and controls need no word anywhere else. One that is chosen in the
 * bar for good has a `choice`; one that is begun on the selected shapes and ends has a `start`.
 */
export function defineShapeMode<Mode extends ShapeModeController>(spec: ShapeModeSpec<Mode>): ShapeMode {
  /** The controllers of the sessions that are open, by what each session has of the mode. */
  const controllers = new WeakMap<OpenShapeMode, Mode>();
  const modeOf = ({ shapeModes }: ShapeModeContext) => {
    const open = shapeModes?.find((open) => controllers.has(open));
    return open && controllers.get(open);
  };
  const choice = spec.choice;

  return {
    id: spec.id,
    keys: spec.keys ?? {},
    choice,
    start: spec.start,
    forStrokes: spec.forStrokes ?? true,
    operators: [
      ...(choice ? [defineOperator<ShapeModeContext>({
        id: choice.operator, label: choice.command ?? choice.label, category: 'tool', description: choice.description,
        run: ({ shapes, chooseTool }) => {
          shapes.update({ kind: choice.kind });
          chooseTool('shape');
        }
      })] : []),
      ...(spec.operators?.((definition) => defineOperator({
        ...definition,
        when(context: ShapeModeContext, params) {
          const mode = modeOf(context);
          return !!mode && (definition.when?.(mode, params, context) ?? true);
        },
        run: (context: ShapeModeContext, params) => definition.run(modeOf(context)!, params, context)
      })) ?? [])
    ],
    open(host) {
      const mode = spec.create(host);
      const { Overlay, Bar, Controls } = spec;
      const open: OpenShapeMode = {
        id: spec.id,
        canvasAction: mode.canvasAction,
        step: (direction) => mode.step?.(direction) ?? false,
        atHand: () => spec.atHand?.(mode),
        holdsHandles: () => !!spec.holdsHandles?.(mode),
        picksSeveral: () => !!spec.picksSeveral?.(mode),
        hidesPaint: () => !!spec.hidesPaint?.(mode),
        hidesBar: () => !!spec.hidesBar?.(mode),
        marks: (scale) => spec.marks?.(mode, scale) ?? [],
        Overlay: (props) => Overlay && <Overlay mode={mode} host={host} area={props.area} toScreen={props.toScreen} dispatch={props.dispatch} />,
        Bar: (props) => Bar && <Bar mode={mode} host={host} area={props.area} toScreen={props.toScreen} dispatch={props.dispatch} />,
        Controls: (props) => Controls && <Controls mode={mode} host={host} area={props.area} toScreen={props.toScreen} dispatch={props.dispatch} />
      };
      controllers.set(open, mode);
      return open;
    }
  };
}

type ShapeModeSpec<Mode extends ShapeModeController> = {
  /** Unique among the modes. */
  id: string;
  /** Creates the controller for one session, within a Solid owner. */
  create: (host: ShapeModeHost) => Mode;
  /** The mode is one of what the bar of the shape tool chooses from. */
  choice?: ShapeModeChoice;
  /** The mode is begun on the selected shapes, with a button of the bar of the shape tool. */
  start?: ShapeModeStart;
  /** Whether it works on strokes that brushes paint; true by default. */
  forStrokes?: boolean;
  /**
   * The commands of the mode. Those without a session, such as in the catalogue of parts, are not available; the others
   * are unless `when` says so.
   */
  operators?: (operator: DefineModeOperator<Mode>) => readonly AnyOperator<ShapeModeContext>[];
  keys?: ShapeModeKeys;
  /** What the canvas shows of the mode while the tool is active, for a document pixel of `scale` CSS pixels. */
  marks?: (mode: Mode, scale: number) => readonly CanvasMark[];
  /** Whether the mode has something of its own to hold, so that the box around the shapes shows no handles. */
  holdsHandles?: (mode: Mode) => unknown;
  /** The shapes a contact is likely to change next, where those are not simply the selected ones. */
  atHand?: (mode: Mode) => readonly VectorShape[] | undefined;
  /** Whether taps pick things of which there can be several. */
  picksSeveral?: (mode: Mode) => unknown;
  /** Whether the fill and the line of the next shape have no use. */
  hidesPaint?: (mode: Mode) => unknown;
  /** Whether `Bar` is there in place of the bar of the shape tool. */
  hidesBar?: (mode: Mode) => unknown;
  /** Shows only while `hidesBar`. */
  Bar?: ShapeModePart<Mode>;
  /** Controls in the bar of the shape tool; decides itself when there are any. */
  Controls?: ShapeModePart<Mode>;
  /** What lies beside the work on the canvas; decides itself when there is any. `area` leaves the bar of the tool free. */
  Overlay?: ShapeModePart<Mode>;
};

/** What every mode has; the rest of a controller is only for its own spec. */
export type ShapeModeController = {
  canvasAction: CanvasAction;
  /** Undo or redo of what is not in the drawing yet; false when the drawing's own history is next. */
  step?: (direction: 'undo' | 'redo') => boolean;
};

/** Claims contacts of the canvas; see `attachInput`. */
type CanvasAction = NonNullable<Parameters<typeof attachInput>[1]['canvasAction']>;

/** What a session offers its modes. */
export type ShapeModeHost = {
  shapes: Shapes;
  /** Whether the shape tool is active with `kind` chosen in its bar. */
  chosen: (kind: ShapeSettings['kind']) => boolean;
  /** Whether the shape tool is active and takes hold of shapes, which nothing transforms now. */
  takesHold: () => boolean;
  /** The vector layers that show, bottom to top. */
  layers: () => readonly VectorLayerView[];
  activeLayer: () => string;
  /** Foreground and background colors, `#rrggbb`. */
  colors: () => { foreground: string; background: string };
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** Document point to CSS pixels of the canvas, and back. */
  toScreen: (point: Point) => Point;
  toDocument: (point: Point) => Point;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  /** The same after a change of the view that Solid has not flushed yet. */
  latestScale: () => number;
  canEdit: () => boolean;
  /** Changes the drawing, as one undo step. */
  commit: (command: VectorCommand) => Promise<OperationSettlement>;
  onError: (error: PaintError) => void;
};

/** A button that chooses the mode, and the command it is. */
export type ShapeModeChoice = {
  kind: ShapeSettings['kind'];
  operator: string;
  label: string;
  /** What the command is called where the button is not by it; `label` by default. */
  command?: string;
  /** Explains the command, and `title` the button. */
  description: string;
  title: string;
  icon: SketchIconName;
  key?: { letter: string; shift?: true };
};

/** A button that begins the mode; the command is one of `operators`. */
export type ShapeModeStart = {
  operator: string;
  label: string;
  title: string;
  icon: SketchIconName;
  /** In the menu that arranges shapes rather than in the bar. */
  arranges?: true;
};

/** Commands that keys run while they are available, by their ids. */
export type ShapeModeKeys = { enter?: string; escape?: string; delete?: string };

/** What a component of a mode gets. */
export type ShapeModePart<Mode> = (props: { mode: Mode; host: ShapeModeHost } & ShapeModePlace) => JSX.Element;

/** Where the screen has the parts of modes. */
export type ShapeModePlace = {
  /** The part of the canvas free of everything else, in CSS pixels. */
  area: ViewSize & { left: number };
  /** Follows the view as it moves. */
  toScreen: (point: Point) => Point;
  dispatch: (operator: string, params?: unknown) => void;
};

/** What the commands of modes need of their session. */
export type ShapeModeContext = {
  shapes: Pick<Shapes, 'update' | 'chosen'>;
  chooseTool: (tool: PaintTool) => void;
  /** Absent without a drawing. */
  shapeModes?: readonly OpenShapeMode[];
};

type DefineModeOperator<Mode> = <Schema extends z.ZodType | undefined = undefined>(
  definition: Omit<OperatorDefinition<ShapeModeContext, Schema>, 'when' | 'run'> & {
    when?: (mode: Mode, params: Parameters<OperatorDefinition<ShapeModeContext, Schema>['run']>[1] | undefined, context: ShapeModeContext) => boolean;
    run: (mode: Mode, params: Parameters<OperatorDefinition<ShapeModeContext, Schema>['run']>[1], context: ShapeModeContext) => unknown;
  }
) => AnyOperator<ShapeModeContext>;

/** A mode as the list has it, before any session is open. */
export type ShapeMode = {
  readonly id: string;
  readonly keys: ShapeModeKeys;
  readonly choice?: ShapeModeChoice;
  readonly start?: ShapeModeStart;
  readonly forStrokes: boolean;
  readonly operators: readonly AnyOperator<ShapeModeContext>[];
  open: (host: ShapeModeHost) => OpenShapeMode;
};

/** A mode in a session. What its functions tell is said at `defineShapeMode`. */
export type OpenShapeMode = {
  readonly id: string;
  readonly canvasAction: CanvasAction;
  step: (direction: 'undo' | 'redo') => boolean;
  atHand: () => readonly VectorShape[] | undefined;
  holdsHandles: () => boolean;
  picksSeveral: () => boolean;
  hidesPaint: () => boolean;
  hidesBar: () => boolean;
  marks: (scale: number) => readonly CanvasMark[];
  Overlay: (props: ShapeModePlace) => JSX.Element;
  Bar: (props: ShapeModePlace) => JSX.Element;
  Controls: (props: ShapeModePlace) => JSX.Element;
};
