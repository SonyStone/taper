import type { Point } from '@taperpaint/core/camera';
import type { CornerKind } from '@taperpaint/core/vectorCorners';
import type { VectorNode, VectorShape } from '@taperpaint/core/vectorShapes';
import { loadGeometry, type Geometry } from '@taperpaint/geometry';
import { createEffect, createMemo, createSignal } from 'solid-js';
import type { PlacedShape, Shapes } from '../shapes';
import { cleanLine, pointsAlong, pointsBetween, toleranceOf } from './cleanPath';
import { evenedHandle, withReach } from './curvature';
import { evenCurveOut, fillCurve, fullnessOf, percentOf } from './fullness';
import {
  bendCurve, canRound, canSlide, cornerGrip, curveCount, distanceBetween, insertNode, kindOf, lineCount, moveNodes, openPaths, opposite, pullHandle, removeNodes, reversed, setCorner, setKind,
  slideNode, throughPoint, type NodeKind, type PathLine, type Side
} from './pathEdit';
import { cornerGrips, endAt, fullnessGrips, gripDistance, hitAt, shownHandles, tailNode, type CurveRef, type Hit, type NodeRef, type Handhold, type PickedPath, type Tail } from './pathHit';

/**
 * The pen of the shape tool: draws paths point by point and changes the points of the selected shapes, whichever tool
 * drew them, of several at once too, or those of the line that selected text stands on. Built on `createShapes`, which keeps the shapes.
 *
 * With nothing selected a press places the first point, and further presses go on from it; a drag pulls the point's
 * handles out. A press on the first point closes the line, one on the last point ends it, and one on the end of an
 * open line goes on from there. Of a selected shape, points and handles are dragged, and so is the line itself, which
 * bends; a tap on the line puts a point there. The grip inside of a picked bend rounds it. The one between both handles
 * of a curve makes the curve fuller or flatter, and with it the others between picked points, without turning a handle;
 * a tap evens the two handles out. A drag beside the shape picks the points in its box, or handles where there are no
 * points in it. Each of these is one undo step. Touch keeps navigating. `clean` leaves points out that the
 * line does without, which shows until it is kept or dropped; nothing else is changed meanwhile. With its brush only
 * those go that the pen passes. With `comb` the lines worked on show how much they bend, and a handle pulled near to
 * where the line bends as much on both sides of its point snaps to that.
 * A tap with Shift on another shape has its points show too.
 * Must be created within a Solid owner.
 */
export function createPen(options: {
  /** The shape tool is active with the pen chosen. */
  active: () => boolean;
  shapes: Pick<Shapes,
    'heldAll' | 'chosen' | 'find' | 'outlined' | 'select' | 'pick' | 'deselect' | 'showChanged' | 'putChanged' | 'replace' | 'revert' | 'put' | 'add' | 'draw' |
    'remove' | 'nextPaint' | 'several'
  > & { canvasAction: Pick<Shapes['canvasAction'], 'enabled'> };
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** Document point to CSS pixels of the canvas, and back. */
  toScreen: (point: Point) => Point;
  toDocument: (point: Point) => Point;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  /** Whether to show how much lines bend, and to have handles snap to an even bend. */
  comb: () => boolean;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  const [work, showWork] = createSignal<Work>(idle);
  const [gesture, setGesture] = createSignal<Gesture>();
  const [slides, setSlides] = createSignal(false);
  /** How strongly points were cleaned last, from 0 to 100. */
  let strength = 20;
  const [cleaning, showCleaning] = createSignal<Cleaning>();
  /** A new path on its way to its layer, as it is by now. */
  const [arriving, showArriving] = createSignal<VectorShape>();
  /** The same values between an event and Solid's next flush. */
  let now: Work = idle;
  let coming: VectorShape | undefined;
  let cleaned: Cleaning | undefined;
  /** Where the brush is, while it is pressed. */
  let wiped: Point | undefined;
  let contact: Contact | undefined;

  createEffect(options.active, (active) => {
    if (!active) {
      dropCleaning();
      contact = undefined;
      setGesture(undefined);
      setWork(idle);
      setSlides(false);
    }
  });

  // Another change of the shapes, such as an undo, leaves nothing to clean.
  createEffect(() => {
    const held = cleaning();
    return held?.at.shapes.map((before) => ({ before, now: shapes.find(before.id)?.shape }));
  }, (found) => {
    // The engine may send the same shape again.
    if (found?.some(({ before, now }) => now !== before && JSON.stringify(now) !== JSON.stringify(before))) {
      dropCleaning();
    }
  });

  /** The path the pen works on, as a drag in progress has it, with what is picked of it. */
  const path = createMemo((): PickedPath | undefined => {
    if (!options.active()) {
      return undefined;
    }

    const held = gesture() ?? cleaning();
    if (held) {
      return held;
    }

    const coming = arriving();
    const all = coming ? [coming] : shapes.chosen();
    const opened = openPaths(all);
    return opened ? { lines: opened.lines, ...workOn(work(), all, opened.lines) } : work().start && { lines: [{ closed: false, nodes: [work().start!] }], picks: [], tail: startTail };
  });

  const view = createMemo((): PenView | undefined => {
    const shown = path();
    const held = cleaning();
    const over = options.active() && !gesture() ? options.hovered() : undefined;
    const pointer = held ? undefined : over;
    const brush = held?.wipes && (held.wipe ?? over);
    if (!shown) {
      return undefined;
    }

    const hover = pointer && hitAt(shown, pointer, reach(), options.scale());
    return {
      lines: shown.lines, picks: shown.picks, tail: shown.tail, note: gesture()?.note, box: gesture()?.box, busy: !!gesture(), fills: gesture()?.fills, comb: options.comb(),
      ...(held && { before: held.at.lines }), ...(brush && { brush: { at: brush, reach: brushReach } }),
      ...(hover && { hover }),
      ...(pointer && !hover && shown.tail && { next: pointer })
    };
  });

  return {
    /** What the canvas shows of the pen's work; undefined while there is nothing to change. */
    view,
    /** Whether the pen has taken over the selected shapes, whose box then has no handles. */
    works: () => path() !== undefined,
    /** The shapes that something is picked of, or all that are selected while nothing is: those a drag is likely to change. */
    atHand: createMemo((): readonly VectorShape[] => {
      const picked = new Set(path()?.picks.map(({ line }) => line));
      let from = 0;
      return !picked.size ? shapes.chosen() : shapes.chosen().filter((shape) => {
        const first = from;
        from += lineCount(shape);
        return Array.from({ length: from - first }, (_, index) => first + index).some((line) => picked.has(line));
      });
    }),
    /** Whether a line is being drawn that the next press goes on with. */
    drawing: () => path()?.tail !== undefined,
    /** The picked points as the bar next to them shows them; undefined while there are none or they are being changed. */
    picked: createMemo((): PickedNodes | undefined => {
      const shown = path();
      const nodes = shown && !gesture() && !cleaning() && !shown.tail ? nodesOf(shown.picks) : [];
      if (!shown || !nodes.length) {
        return undefined;
      }

      const corners = nodes.map(({ line, node }) =>
        (canRound(shown.lines[line]!, node) ? (shown.lines[line]!.nodes[node]!.corner ?? { radius: 0, kind: 'round' as const }) : undefined));
      const [corner] = corners;
      const kinds = new Set(nodes.map(({ line, node }) => kindOf(shown.lines[line]!, node)));
      const [only, ...others] = nodes;
      return {
        points: [...[...cornerGrips(shown, options.scale()), ...fullnessGrips(shown, options.scale())].map(({ point }) => point), ...nodes.flatMap(({ line, node }) => {
          const { in: before, out: after, x, y } = shown.lines[line]!.nodes[node]!;
          return [{ x, y }, ...(before ? [before] : []), ...(after ? [after] : [])];
        })],
        kind: kinds.size === 1 ? [...kinds][0] : undefined,
        slidable: !others.length && canSlide(shown.lines[only!.line]!, only!.node),
        ...(corner && corners.every((other) => other) && { corner })
      };
    }),
    /** Whether a drag of a point moves it along the line, which stays as it is. */
    slides,
    setSlides(on: boolean) {
      setSlides(on);
    },
    /** Makes the picked points corners or smooth ones. */
    setKind(kind: NodeKind) {
      const at = current();
      if (at && options.canEdit()) {
        const lines = at.lines.map((line, index) =>
          nodesOf(at.picks).filter((pick) => pick.line === index).reduce((changed, { node }) => setKind(changed, node, kind), line));
        keepChange(at, { ...at, lines, picks: nodesOf(at.picks).map(asPoint) });
      }
    },
    /** Rounds or cuts the picked bends, or changes how; `keep` false only shows it. */
    corner(patch: { radius?: number; kind?: CornerKind }, keep = true) {
      const at = current();
      if (at && options.canEdit()) {
        const change = { ...at, lines: rounded(at, patch) };
        if (keep) {
          keepChange(at, change);
        } else {
          display(at, change);
        }
      }
    },
    /**
     * Leaves out points that the line does without: between the picked ones, or of the whole line of a single one. It
     * shows on the canvas until `finish` keeps it or `release` drops it. What computes it is loaded with the first call.
     */
    async clean(): Promise<void> {
      const picks = nodesOf(current()?.picks ?? []);
      const geometry = picks.length ? await loadGeometry() : undefined;
      const at = current();
      // The drawing may have gone on while it was loaded.
      if (!geometry || !at || at.fresh || coming || at.tail || contact || !options.active() || !options.canEdit() || !samePicks(picks, nodesOf(at.picks))) {
        return;
      }

      const [left, top, right, bottom] = at.lines.flatMap(({ nodes }) => nodes).reduce(
        ([left, top, right, bottom], { x, y }) => [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)] as const,
        [Infinity, Infinity, -Infinity, -Infinity] as const
      );
      const loose = at.lines.map((line, index) => pointsBetween(line, picks.filter((pick) => pick.line === index).map(({ node }) => node)));
      showCleaned({
        at, geometry, loose, lines: at.lines, picks: [], strength, size: Math.max(right - left, bottom - top),
        around: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
      });
    },
    /** What is being cleaned, for the bar beside it: how strongly, and how many points the shape had and has. */
    cleaning: createMemo((): PenCleaning | undefined => {
      const held = cleaning();
      const count = (lines: readonly PathLine[]) => lines.reduce((sum, { nodes }) => sum + nodes.length, 0);
      return held && {
        strength: held.strength, points: held.around, before: count(held.at.lines), after: count(held.lines),
        ...(held.wipes && { brush: held.wipes.length > 1 ? 'used' as const : 'ready' as const })
      };
    }),
    /** Cleans more or less strongly, from 0, where nothing of the shape seems to change, to 100. */
    setCleaning(value: number) {
      if (cleaned) {
        strength = value;
        showCleaned({ ...cleaned, strength });
      }
    },
    /** Has only the points go that the pen passes from now on, along any line of the shape, or again those that were asked for. */
    setCleanBrush(on: boolean) {
      if (cleaned && on !== !!cleaned.wipes) {
        const { wipes: _, wipe: __, ...rest } = cleaned;
        showCleaned({ ...rest, ...(on && { wipes: [rest.at.lines.map(() => new Set<number>())] }) });
      }
    },
    /** Drops what `corner` shows without keeping it. */
    revert: () => shapes.revert(),
    /** Takes the picked points away, the line keeping its course as far as it can, or the picked handles. */
    remove() {
      const at = current();
      if (!at?.picks.length || !options.canEdit()) {
        return;
      }

      const points = at.picks.filter(({ part }) => part === 'point');
      const lines = points.length
        ? at.lines.map((line, index) => {
            const gone = new Set(points.filter((pick) => pick.line === index).map(({ node }) => node));
            return gone.size ? (removeNodes(line, gone) ?? { ...line, nodes: [] }) : line;
          })
        : at.lines.map((line, index) => ({
            ...line,
            nodes: line.nodes.map((node, place) => {
              const handles = at.picks.filter((pick) => pick.line === index && pick.node === place);
              return handles.length ? withoutHandles(node, handles.map(({ part }) => part as Side)) : node;
            })
          }));
      if (lines.some(({ nodes }) => nodes.length)) {
        keepChange(at, { lines, picks: points.length ? [] : nodesOf(at.picks).map(asPoint) });
      } else {
        setWork(idle);
        void shapes.remove();
      }
    },
    /** Keeps what is cleaned, or ends the line being drawn where it is. */
    finish() {
      const held = cleaned;
      if (!held) {
        finish();
      } else if (held.lines.every((line, index) => line === held.at.lines[index])) {
        dropCleaning();
      } else {
        setCleaned(undefined);
        keepChange(held.at, { lines: held.lines, picks: [] });
      }
    },
    /** Lets go of one thing: what is cleaned, which goes back as it was, the line being drawn, or else what is picked. */
    release() {
      if (cleaned) {
        dropCleaning();
      } else if (now.start || current()?.tail) {
        finish();
      } else {
        setWork({ ...now, picks: [] });
      }
    },
    /** Undo of what is not in the drawing yet: the last use of the brush, cleaning, or a first point; false when the drawing's own history is next. */
    step(direction: 'undo' | 'redo'): boolean {
      if (cleaned) {
        if (direction === 'undo' && cleaned.wipes && cleaned.wipes.length > 1) {
          showCleaned({ ...cleaned, wipes: cleaned.wipes.slice(0, -1) });
        } else {
          dropCleaning();
        }

        return direction === 'undo';
      }

      if (direction === 'redo' || !now.start) {
        return false;
      }

      setWork(idle);
      return true;
    },
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && shapes.canvasAction.enabled(event),
      run(point: Point, { shiftKey }: { shiftKey: boolean }) {
        contact = undefined;
        if (cleaned?.wipes) {
          showCleaned({ ...cleaned, wipes: [...cleaned.wipes, cleaned.wipes.at(-1)!] });
          wipe(point);
        }

        if (!options.canEdit() || cleaned) {
          return;
        }

        const at = current();
        const from = shiftKey && at?.tail && !hitAt(at, point, reach(), options.scale())
          ? onEighth(at.lines[at.tail.line]!.nodes[tailNode(at.lines, at.tail).node]!, point)
          : point;
        contact = { from: point, node: from, at, hit: at && hitAt(at, point, reach(), options.scale()), adds: shiftKey || shapes.several(), moved: false };
      },
      move(point: Point, { shiftKey }: { shiftKey: boolean }) {
        if (wiped) {
          wipe(point);
        }

        if (!contact) {
          return;
        }

        contact.moved ||= distanceBetween(contact.from, point) * options.scale() > tapSlop;
        if (contact.moved) {
          contact.change = dragged(contact, point, shiftKey);
          setGesture(contact.change);
          display(contact.at, contact.change);
        }
      },
      end(cancelled: boolean) {
        if (wiped && cleaned?.wipes) {
          const { wipe: _, ...rest } = cleaned;
          const [before, after] = cleaned.wipes.slice(-2);
          showCleaned({ ...rest, ...((cancelled || before === after) && { wipes: cleaned.wipes.slice(0, -1) }) });
        }

        wiped = undefined;
        const ended = contact;
        contact = undefined;
        setGesture(undefined);
        if (!ended) {
          return;
        }

        if (cancelled) {
          if (ended.change && coming) {
            shapes.draw(coming);
          } else if (ended.change) {
            shapes.draw(undefined);
            void shapes.revert();
          }
        } else if (ended.change) {
          keepChange(ended.at, ended.change);
        } else if (!ended.moved) {
          tap(ended);
        }
      }
    }
  };

  /** Takes the brush on to `point`. */
  function wipe(point: Point) {
    const held = cleaned!;
    const [before, after] = held.wipes!.slice(-2) as [Loose, Loose];
    const passed = held.at.lines.map((line) => pointsAlong(line, wiped ?? point, point, brushReach / options.scale()));
    wiped = point;
    if (passed.every((points, index) => points.every((node) => after[index]!.has(node)))) {
      setCleaned({ ...held, wipe: point });
      return;
    }

    const next = after.map((own, index) => (passed[index]!.length ? new Set([...own, ...passed[index]!]) : own));
    showCleaned({ ...held, wipe: point, wipes: [...held.wipes!.slice(0, -2), before, next] });
  }

  /** Shows the shape cleaned as `next` says. Lines that nothing new is asked of stay as `cleaned` has them. */
  function showCleaned(next: Cleaning) {
    const { at, geometry, size } = next;
    const [loose, last] = [looseOf(next), cleaned && looseOf(cleaned)];
    const tolerance = toleranceOf(next.strength, size);
    const lines = at.lines.map((line, index) => (
      cleaned && last![index] === loose[index] && cleaned.strength === next.strength ? cleaned.lines[index]! : cleanLine(geometry, line, tolerance, loose[index]!)
    ));
    setCleaned({ ...next, lines });
    shapes.showChanged(at.close(lines).shapes);
  }

  function dropCleaning() {
    if (cleaned) {
      wiped = undefined;
      setCleaned(undefined);
      void shapes.revert();
    }
  }

  function setCleaned(next: Cleaning | undefined) {
    cleaned = next;
    showCleaning(next);
  }

  /** The paths that a change starts from, whatever is shown of them. */
  function current(): Current | undefined {
    const all = coming ? [coming] : (shapes.heldAll()?.shapes ?? []);
    const opened = openPaths(all);
    if (opened) {
      return { shapes: all, ...opened, ...workOn(now, all, opened.lines) };
    }

    // The first point waits for the second to make a shape with it.
    return now.start && !all.length ? newPath(now.start) : undefined;
  }

  function newPath(start: VectorNode): Current {
    const shape: VectorShape = {
      id: crypto.randomUUID(), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }] }] },
      matrix: [1, 0, 0, 1, start.x, start.y], ...shapes.nextPaint()
    };
    return { shapes: [shape], close: openPaths([shape])!.close, lines: [{ closed: false, nodes: [start] }], picks: [], tail: startTail, fresh: true };
  }

  function tap({ at, hit, from, node, adds }: Contact) {
    if (!at) {
      const other = shapes.outlined(from);
      if (other) {
        selectOther(other, adds);
      } else {
        // Text that is selected has no points, and a new line has nothing to do with it.
        shapes.deselect();
        setWork({ ...idle, start: { x: node.x, y: node.y } });
      }

      return;
    }

    switch (hit?.kind) {
      case 'node': {
        const own = at.tail && tailNode(at.lines, at.tail);
        if (own && samePoint(own, hit)) {
          finish();
        } else {
          const picks = picked(at.picks, asPoint(hit), adds);
          setWork(workWith(at.shapes, { lines: at.lines, picks, ...(!adds && { tail: endAt(at.lines, hit) }) }));
        }

        break;
      }
      case 'close':
        keepChange(at, closed(at, at.tail!));
        break;
      case 'handle':
        setWork(workWith(at.shapes, { ...at, picks: picked(at.picks, { line: hit.line, node: hit.node, part: hit.side }, adds) }));
        break;
      case 'curve': {
        const lines = at.lines.with(hit.line, insertNode(at.lines[hit.line]!, hit.curve, hit.t));
        keepChange(at, { lines, picks: [{ line: hit.line, node: hit.curve + 1, part: 'point' }] });
        break;
      }
      case 'fullness':
        keepChange(at, { ...at, lines: filled(at, hit, evenCurveOut) });
        break;
      case 'ghost':
      case 'corner':
        break;
      default: {
        if (at.tail) {
          keepChange(at, placed(at, at.tail, { x: node.x, y: node.y }));
          break;
        }

        const other = shapes.outlined(from);
        if (other) {
          setWork(idle);
          selectOther(other, adds);
        } else if (at.picks.length) {
          setWork(workWith(at.shapes, { ...at, picks: [] }));
        } else {
          setWork(idle);
          shapes.deselect();
        }
      }
    }
  }

  /** Selects a shape that was not, or puts it to those that are. */
  function selectOther(other: PlacedShape, adds: boolean) {
    if (adds) {
      shapes.pick(other.layerId, other.shape.id, true);
    } else {
      void shapes.select(other);
    }
  }

  /** What a drag from `contact` to `point` makes of the path. */
  function dragged({ at, hit, from, node, adds }: Contact, point: Point, even: boolean): Gesture {
    if (!at) {
      return { lines: [{ closed: false, nodes: [roundNode(node, point, even)] }], picks: [], tail: startTail };
    }

    const [dx, dy] = [point.x - from.x, point.y - from.y];
    const own = hit && at.lines[hit.line]!;
    const withLine = (line: PathLine) => at.lines.with(hit!.line, line);
    switch (hit?.kind) {
      case 'node': {
        const pick = asPoint(hit);
        const picks = at.picks.some((other) => samePick(other, pick)) ? at.picks : picked(at.picks, pick, adds);
        const tail = at.tail;
        if (slides() && picks.length === 1 && canSlide(own!, hit.node)) {
          return { lines: withLine(slideNode(own!, hit.node, point)), picks, tail };
        }

        const by = even ? onEighth({ x: 0, y: 0 }, { x: dx, y: dy }) : { x: dx, y: dy };
        return {
          lines: at.lines.map((line, index) => {
            const moved = new Set(picks.filter((other) => other.line === index && other.part === 'point').map(({ node }) => node));
            return moved.size ? moveNodes(line, moved, by.x, by.y) : line;
          }),
          picks, tail
        };
      }
      case 'handle': {
        const pick: Handhold = { line: hit.line, node: hit.node, part: hit.side };
        const handles = at.picks.filter(({ part }) => part !== 'point');
        if (handles.length > 1 && handles.some((other) => samePick(other, pick))) {
          return { ...turned(at, handles, pick, point), tail: at.tail };
        }

        const { line, note } = pulled(own!, hit.node, hit.side, point, even);
        return { lines: withLine(line), picks: at.picks, tail: at.tail, ...(note && { note: { at: point, text: note } }) };
      }
      case 'ghost': {
        const { line, note } = pulled(own!, hit.node, hit.side, point, even);
        return { lines: withLine(line), picks: at.picks, ...(note && { note: { at: point, text: note } }) };
      }
      case 'curve': {
        const ends = [hit.curve, (hit.curve + 1) % own!.nodes.length];
        return {
          lines: withLine(bendCurve(own!, hit.curve, hit.t, dx, dy)), picks: ends.map((node) => ({ line: hit.line, node, part: 'point' }))
        };
      }
      case 'corner': {
        const { direction, away, growth } = cornerGrip(own!, hit.node, gripDistance / options.scale());
        const radius = Math.max(0, (away + dx * direction.x + dy * direction.y) * growth);
        // No larger than there is room for, so that pulling back shows at once.
        const { size } = cornerGrip(setCorner(own!, hit.node, { radius }), hit.node, 0);
        const whole = Math.round(size);
        return {
          lines: rounded(at, { radius: whole }), picks: at.picks, note: { at: point, text: `${whole} px` }
        };
      }
      case 'fullness': {
        const { outward, height } = fullnessOf(own!, hit.curve)!;
        const factor = (height + dx * outward.x + dy * outward.y) / height;
        const lines = filled(at, hit, (line, curve) => fillCurve(line, curve, factor));
        const percent = percentOf(fullnessOf(lines[hit.line]!, hit.curve)!);
        return { lines, picks: at.picks, fills: hit, ...(percent && { note: { at: point, text: percent } }) };
      }
      case 'close':
        return closed(at, at.tail!, point);
      default:
        return at.tail ? placed(at, at.tail, roundNode(node, point, even)) : boxed(at, from, point, adds);
    }
  }

  /**
   * A handle pulled to `to`. Near where the line would go through its point unbent it snaps to that and stays so, and
   * with the comb also to the length with which the line bends evenly there.
   */
  function pulled(line: PathLine, index: number, side: Side, to: Point, even: boolean): { line: PathLine; note?: string } {
    const { smooth, ...node } = line.nodes[index]!;
    const at = even ? onEighth(node, to) : to;
    if (smooth && node[opposite(side)]) {
      const turned = pullHandle(line, index, side, at);
      return evened(turned, index, side) ?? { line: turned };
    }

    const through = throughPoint(line, index, side, at, snapReach / options.scale());
    const next = {
      line: { ...line, nodes: line.nodes.with(index, { ...node, [side]: through ?? at, ...(through && { smooth: true }) }) },
      ...(through && { note: node[opposite(side)] ? 'Smooth' : 'In line' })
    };
    return (through && evened(next.line, index, side)) || next;
  }

  /** `line` with a handle as long as it bends evenly with, if that is near and to be snapped to. */
  function evened(line: PathLine, index: number, side: Side): { line: PathLine; note: string } | undefined {
    const at = options.comb() ? evenedHandle(line, index, side) : undefined;
    return at && distanceBetween(at, line.nodes[index]![side]!) * options.scale() <= snapReach
      ? { line: withReach(line, index, side, at), note: 'Even curvature' }
      : undefined;
  }

  /** The lines of `at` with the picked bends rounded or cut as `patch` says. */
  function rounded(at: PickedPath, patch: { radius?: number; kind?: CornerKind }): readonly PathLine[] {
    return nodesOf(at.picks).reduce((lines, { line, node }) => (
      canRound(lines[line]!, node) ? lines.with(line, setCorner(lines[line]!, node, patch)) : lines
    ), at.lines);
  }

  /** The lines of `at` with `change` made to the curve at `held`, and if both its ends are picked, to all such curves. */
  function filled(at: PickedPath, held: CurveRef, change: (line: PathLine, curve: number) => PathLine): readonly PathLine[] {
    const isPicked = (line: number, node: number) => at.picks.some((pick) => samePick(pick, asPoint({ line, node })));
    const between = at.lines.flatMap((line, index) => Array.from({ length: curveCount(line) }, (_, curve) => ({ line: index, curve }))
      .filter(({ curve }) => isPicked(index, curve) && isPicked(index, (curve + 1) % line.nodes.length) && fullnessOf(line, curve)));
    const together = between.some(({ line, curve }) => line === held.line && curve === held.curve) ? between : [held];
    return together.reduce((lines, { line, curve }) => {
      const changed = change(lines[line]!, curve);
      return changed === lines[line] ? lines : lines.with(line, changed);
    }, at.lines);
  }

  /** The picked handles turned and lengthened as much as the one at `held` is when it comes to `to`. */
  function turned(at: Current, handles: readonly Handhold[], held: Handhold, to: Point): PickedPath {
    const node = at.lines[held.line]!.nodes[held.node]!;
    const before = node[held.part as Side]!;
    const [from, after] = [{ x: before.x - node.x, y: before.y - node.y }, { x: to.x - node.x, y: to.y - node.y }];
    const square = from.x ** 2 + from.y ** 2 || 1;
    // The turn and the growth in one, as a complex number.
    const [real, imaginary] = [(after.x * from.x + after.y * from.y) / square, (after.y * from.x - after.x * from.y) / square];
    const lines = handles.reduce((lines, { line, node: index, part }) => {
      const node = lines[line]!.nodes[index]!;
      const own = at.lines[line]!.nodes[index]![part as Side]!;
      const [x, y] = [own.x - node.x, own.y - node.y];
      return lines.with(line, pullHandle(lines[line]!, index, part as Side, {
        x: node.x + x * real - y * imaginary, y: node.y + x * imaginary + y * real
      }));
    }, at.lines);
    return { lines, picks: at.picks };
  }

  /** The points in the box between two points, upright on the screen, or the handles that show in it where it has none. */
  function boxed(at: Current, from: Point, to: Point, adds: boolean): Gesture {
    const [a, b] = [options.toScreen(from), options.toScreen(to)];
    const inside = (point: Point) => {
      const { x, y } = options.toScreen(point);
      return x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x) && y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y);
    };
    const points = at.lines.flatMap(({ nodes }, line) =>
      nodes.flatMap((point, node): Handhold[] => (inside(point) ? [{ line, node, part: 'point' }] : [])));
    const found = points.length
      ? points
      : shownHandles(at).filter(({ point }) => inside(point)).map(({ line, node, side }): Handhold => ({ line, node, part: side }));
    return {
      lines: at.lines,
      picks: adds ? [...new Map([...at.picks, ...found].map((pick) => [`${keyOf(pick)} ${pick.part}`, pick])).values()] : found,
      box: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map(options.toDocument)
    };
  }

  /** Shows a change on the canvas without keeping it. */
  function display(at: Current | undefined, change: Gesture) {
    if (!at || change.lines === at.lines || isStart(change)) {
      return;
    }

    const { shapes: changed } = at.close(change.lines);
    if (at.fresh || coming) {
      shapes.draw(changed[0]!);
    } else {
      shapes.showChanged(changed);
    }
  }

  /** Makes a change part of the drawing, as one undo step. */
  function keepChange(at: Current | undefined, change: PickedPath) {
    if (!at || isStart(change)) {
      setWork({ ...idle, start: change.lines[0]!.nodes[0] });
      return;
    }

    setWork(workWith(at.shapes, change));
    if (change.lines === at.lines) {
      return;
    }

    const { shapes: changed, gone } = at.close(change.lines);
    if (at.fresh) {
      void add(changed[0]!);
    } else if (coming) {
      setComing(changed[0]!);
      shapes.draw(changed[0]!);
    } else if (gone.length) {
      const { layerId, shapes: all } = shapes.heldAll()!;
      const byId = new Map(changed.map((shape) => [shape.id, shape]));
      const ids = all.map(({ id }) => id);
      void shapes.replace(layerId, ids, all.filter(({ id }) => !gone.includes(id)).map((shape) => byId.get(shape.id) ?? shape));
    } else if (changed.length) {
      void shapes.putChanged(changed);
    }
  }

  /** Puts a new path on its layer, and then what was drawn of it meanwhile. */
  async function add(shape: VectorShape) {
    setComing(shape);
    shapes.draw(shape);
    const settled = await shapes.add(shape);
    const latest = coming!;
    setComing(undefined);
    if (settled.status !== 'committed') {
      setWork(idle);
      return;
    }

    const kept = shapes.find(shape.id);
    if (kept && latest !== shape) {
      await shapes.put({ layerId: kept.layerId, shape: latest });
    }
  }

  function finish() {
    setWork(now.start ? idle : { ...now, picks: [], tail: undefined });
  }

  function setWork(next: Work) {
    now = next;
    showWork(next);
  }

  function setComing(shape: VectorShape | undefined) {
    coming = shape;
    showArriving(shape);
  }

  function reach() {
    return pressReach / options.scale();
  }
}

export type Pen = ReturnType<typeof createPen>;

/** What the canvas shows of the pen's work. */
export type PenView = PickedPath & {
  /** Something is being dragged. */
  busy: boolean;
  /** Shows how much the lines bend that something is picked of. */
  comb?: boolean;
  /** The curve that is being made fuller or flatter. */
  fills?: CurveRef | undefined;
  /** What a press would take hold of. */
  hover?: Hit;
  /** Where the next point of the line would go. */
  next?: Point;
  /** What a drag has snapped to. */
  note: Note | undefined;
  /** The corners of the box that picks points. */
  box: readonly Point[] | undefined;
  /** The lines as they were, while they are being cleaned. */
  before?: readonly PathLine[];
  /** The brush that wipes points away: where it is, and how far around that it reaches, in CSS pixels. */
  brush?: { at: Point; reach: number };
};

/** Cleaning for the bar next to it; see `clean`. */
export type PenCleaning = {
  strength: number; points: readonly Point[]; before: number; after: number;
  /** The brush is chosen, and has passed points or not. */
  brush?: 'ready' | 'used';
};

/** The picked points for the bar next to them. */
export type PickedNodes = {
  /** The points, their handles and the grips of their corners. */
  points: readonly Point[];
  /** What all of them are, if they are the same. */
  kind: NodeKind | undefined;
  /** It is one point that can be moved along the line. */
  slidable: boolean;
  /** How the first of them is rounded or cut, if all of them are bends. */
  corner?: { radius: number; kind: CornerKind };
};

type Note = { at: Point; text: string };
/** The points of each line that may go. */
type Loose = readonly ReadonlySet<number>[];

/**
 * Lines being cleaned, of the points that the picked ones asked for in `loose`, or with the brush of those it passed:
 * `wipes` has them after every use of it, none at first, and `wipe` is where it is pressed. `size` is that of the shape, and `around` the corners of its box.
 */
type Cleaning = PickedPath & {
  at: Current; geometry: Geometry; loose: Loose; wipes?: readonly Loose[]; wipe?: Point; size: number; strength: number; around: readonly Point[];
};
type Gesture = PickedPath & { note?: Note; box?: readonly Point[]; fills?: CurveRef };

/**
 * What is picked and where drawing goes on, for the shapes `of` that and the number of points they had then: another change of the
 * drawing, such as an undo, may give it other points, which nothing was picked of. `start` is a first point without a shape yet.
 */
type Work = { of?: string; counts?: string; picks: readonly Handhold[]; tail?: Tail; start?: VectorNode };

/** The paths being worked on. `fresh` is one that the drawing does not have. */
type Current = PickedPath & { shapes: readonly VectorShape[]; close: NonNullable<ReturnType<typeof openPaths>>['close']; fresh?: true };

/** A press: where it was, where a point goes there, what it holds and what a drag has made of that. */
type Contact = { from: Point; node: Point; at: Current | undefined; hit: Hit | undefined; adds: boolean; moved: boolean; change?: Gesture };

function looseOf({ loose, wipes }: Cleaning): Loose {
  return wipes?.at(-1) ?? loose;
}

const idle: Work = { picks: [] };
const startTail: Tail = { line: 0, end: 'last' };

function workWith(shapes: readonly VectorShape[], { lines, picks, tail }: PickedPath): Work {
  return { of: idsOf(shapes), counts: countsOf(lines), picks, tail };
}

/** What of `work` still holds for `shapes`. */
function workOn(work: Work, shapes: readonly VectorShape[], lines: readonly PathLine[]): Omit<PickedPath, 'lines'> {
  if (work.of !== idsOf(shapes)) {
    return { picks: [] };
  }

  const tail = work.tail && lines[work.tail.line] && !lines[work.tail.line]!.closed ? work.tail : undefined;
  return { picks: work.counts === countsOf(lines) ? work.picks : [], tail };
}

/** Whether there is only the first point of a line, which is no shape yet. */
function isStart({ lines }: PickedPath) {
  return lines.length === 1 && lines[0]!.nodes.length === 1;
}

function idsOf(shapes: readonly VectorShape[]) {
  return shapes.map(({ id }) => id).join();
}

function countsOf(lines: readonly PathLine[]) {
  return lines.map(({ nodes }) => nodes.length).join();
}

/** The line that `tail` ends, with `node` after it. */
function placed({ lines }: PickedPath, tail: Tail, node: VectorNode): PickedPath {
  const line = towards(lines, tail);
  return {
    lines: lines.with(tail.line, { ...line, nodes: [...line.nodes, node] }),
    picks: [{ line: tail.line, node: line.nodes.length, part: 'point' }], tail: { line: tail.line, end: 'last' }
  };
}

/** The line that `tail` ends led back to its other end. A drag to `to` pulls the handles there, as for a new point. */
function closed({ lines }: PickedPath, tail: Tail, to?: Point): PickedPath {
  const line = { ...towards(lines, tail), closed: true };
  const [first] = line.nodes;
  const into = to && mirrored(first!, to);
  const round = into && pullHandle({ ...line, nodes: line.nodes.with(0, { ...first!, in: into, ...(first!.out && { smooth: true }) }) }, 0, 'in', into);
  return { lines: lines.with(tail.line, round ?? line), picks: [{ line: tail.line, node: 0, part: 'point' }] };
}

/** The line of `tail`, turned so that it is its last point. */
function towards(lines: readonly PathLine[], { line, end }: Tail): PathLine {
  return end === 'first' ? reversed(lines[line]!) : lines[line]!;
}

/** A point at `at` with a handle pulled to `to` and the same one on its other side. */
function roundNode(at: Point, to: Point, even: boolean): VectorNode {
  const out = even ? onEighth(at, to) : to;
  return { x: at.x, y: at.y, in: mirrored(at, out), out: { x: out.x, y: out.y }, smooth: true };
}

function mirrored(center: Point, { x, y }: Point): Point {
  return { x: 2 * center.x - x, y: 2 * center.y - y };
}

/** `to` turned about `from` to the nearest multiple of 45°. */
function onEighth(from: Point, to: Point): Point {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
  const along = (to.x - from.x) * Math.cos(angle) + (to.y - from.y) * Math.sin(angle);
  return { x: from.x + along * Math.cos(angle), y: from.y + along * Math.sin(angle) };
}

function withoutHandles({ in: before, out: after, x, y, corner }: VectorNode, gone: readonly Side[]): VectorNode {
  return { x, y, ...(corner && { corner }), ...(before && !gone.includes('in') && { in: before }), ...(after && !gone.includes('out') && { out: after }) };
}

/** `pick` alone, or put to the others or taken from them. */
function picked(picks: readonly Handhold[], pick: Handhold, adds: boolean): readonly Handhold[] {
  const others = picks.filter((other) => !samePick(other, pick));
  return !adds ? [pick] : others.length < picks.length ? others : [...picks, pick];
}

/** The points that something is picked of, each once. */
function nodesOf(picks: readonly Handhold[]): NodeRef[] {
  return [...new Map(picks.map((pick) => [keyOf(pick), pick])).values()];
}

function keyOf({ line, node }: NodeRef) {
  return `${line} ${node}`;
}

function asPoint({ line, node }: NodeRef): Handhold {
  return { line, node, part: 'point' };
}

function samePoint(a: NodeRef, b: NodeRef) {
  return a.line === b.line && a.node === b.node;
}

function samePicks(a: readonly NodeRef[], b: readonly NodeRef[]) {
  return a.length === b.length && a.every((pick, index) => samePoint(pick, b[index]!));
}

function samePick(a: Handhold, b: Handhold) {
  return samePoint(a, b) && a.part === b.part;
}

/** How far beside a point, a handle or the line a press still takes it, in CSS pixels. */
const pressReach = 11;
/** How far around the pen points are wiped away, in CSS pixels. */
const brushReach = 20;
/** How far beside the line through its point a handle snaps to it, in CSS pixels. */
const snapReach = 5;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
