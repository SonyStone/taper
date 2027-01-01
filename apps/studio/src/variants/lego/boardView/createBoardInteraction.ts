import { paintDebugEnabled } from '@taperpaint/core/paintDebugEnabled';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { PaintSession } from '../../../features/session';
import { shareStructure } from '../../../shared/shareStructure';
import { jsonSetting, settingsKeys, settingsStore, textSetting } from '../../../shared/settings/settingsStore';
import { doubleTapMs } from '../../../shared/ui/pressHandlers';
import {
  findPart,
  movedFrame,
  newId,
  panelPadding,
  partData,
  partsBounds,
  pruneOwned,
  viewFraction,
  type Board,
  type Panel,
  type Point,
  type Span
} from '../board';
import { useGrid } from '../grid';
import { nameKit } from '../kitNames';
import { kitOf, unpackKit, type createKits, type Kit } from '../kits';
import { boundsOf, safeArea } from '../layout';
import { joinedWhere, leftInPlace, platesOf, shows } from '../panelPlaces';
import { closePanel, keepFolder, keptPanel, raisePanels, removeTab, showTab, stackOf, tabShown, withoutTab } from '../panelStacks';
import { currentKind, kindLabel, panelTitle, partDefaultSpan, partDefinition, partLooks, partStretch } from '../parts';
import type { CatalogTarget } from '../PartsTray';
import { withoutPenMenu } from '../penMenu';
import { isSection } from '../sectionFit';
import { tidySections } from '../sections';
import { panelEdge } from '../stretchEdge';
import { chipAt, headerChips } from '../panelHeader';
import { edgeMovedBy, wallEdges, type WallEdge } from '../wallRuns';
import { container, openChain, visiblePanels, type VisiblePanelEntry } from '../windows';
import type { BoardStore, WorkspaceControls } from '../workspaces';
import {
  bandRect,
  bandSelection,
  clampEditBar,
  computeGrabOffset,
  distanceTo,
  hit,
  insideRect,
  overlap,
  resizeHandle
} from './boardGeometry';
import {
  aimed,
  draggedPanels,
  edgeSteps,
  grabBlock,
  grouped,
  landing,
  selectedBlock,
  sizedBoard,
  sizeSteps,
  tapDistance,
  ungrouped,
  without,
  type Cargo,
  type Gesture,
  type Scene
} from './boardInteraction';

/** Reactive inputs for `createBoardInteraction`, reading live props via accessors. */
export type BoardInteractionOptions = {
  board: BoardStore;

  /** A switch of the active workspace drops the drag, the selection, the spawn menu and every running wait. */
  workspaces: () => WorkspaceControls | undefined;
  kits: ReturnType<typeof createKits>;
  session: {
    /** A finger beside the edge of the tiles at a wall takes that edge, where it lies on the `canvas`. */
    host: Pick<PaintSession['host'], 'size'> & Partial<Pick<PaintSession['host'], 'canvas'>>;
    tools: Pick<PaintSession['tools'], 'library' | 'current'>;
  };

  /** Leaving edit mode clears the selection, the spawn menu and the Edit bar. */
  editing: () => boolean;
  catalog: () => CatalogTarget | undefined;
  openPanel: () => string | undefined;
  onOpenPanel: (owner: string | undefined) => void;

  /** Where the pen menu is open, in board pixels, and closing it. */
  penMenu?: () => Point | undefined;
  onClosePenMenu?: () => void;

  onCloseCatalog: () => void;
};

/** Own the single active pointer. Only a release, keyboard command or toolbar action writes the board. */
export function createBoardInteraction(options: BoardInteractionOptions) {
  const grid = useGrid();
  const [layer, setLayer] = createSignal<HTMLElement>();
  const [surface, setSurface] = createSignal<HTMLElement>();
  const [discardZone, setDiscardZone] = createSignal<HTMLElement>();
  const [editBar, setEditBar] = createSignal<HTMLElement>();
  const measured = createElementSize(editBar);

  /** The screen with the pixels of the device, whose number changes with the size: both do as the page is zoomed. */
  const screen = createMemo(() => ({ ...options.session.host.size(), scale: globalThis.devicePixelRatio || 1 }));

  function view() {
    const rect = layer()?.getBoundingClientRect();

    return { ...options.session.host.size(), left: rect?.left ?? 0, top: rect?.top ?? 0 };
  }

  function overlay() {
    const rect = layer()?.parentElement?.getBoundingClientRect();

    return { x: rect?.left ?? 0, y: rect?.top ?? 0 };
  }

  const [drag, setDrag] = createSignal<Gesture>();
  /** Where the board lay on the page as the drag began, so that no move of the pointer measures the page. */
  let corner: Point = { x: 0, y: 0 };
  /** What stretches a panel or the tiles at a wall, which changes only from one pixel of the device to the next. */
  const sizing = createMemo(
    () => {
      const d = drag();
      return (d?.type === 'size' || d?.type === 'wall') && d.carried ? d : undefined;
    },
    {
      equals: (a, b) => {
        const [before, after] = [a && sizeSteps(a), b && sizeSteps(b)];
        return a?.scene === b?.scene && before?.columns === after?.columns && before?.rows === after?.rows;
      }
    }
  );
  const isSizing = createMemo(() => sizing() !== undefined);
  /** The board as it is, or while something is stretched, as it becomes. */
  const shown = createMemo(() => {
    const d = sizing();
    return d ? sizedBoard(d) : options.board.board();
  });
  const show = (board: Board) =>
    visiblePanels(
      grid.pitch(),
      board,
      options.openPanel(),
      options.editing(),
      screen(),
      partStretch,
      options.penMenu?.()
    );
  /**
   * The panels as they are while one is dragged out of its stack or section: those that stay, and the panel by itself. A
   * column keeps the place of a section until the panel is let go elsewhere, so that nothing moves under the pointer.
   */
  const apart = createMemo(
    () => {
      const d = drag();
      return d?.type === 'panel' && d.apart && d.carried ? d : undefined;
    },
    { equals: (a, b) => a?.scene === b?.scene }
  );
  /** While something is stretched, what keeps its size and place is the same as before, so that nothing of it is drawn anew. */
  const visible = createMemo<VisiblePanelEntry[]>((before) => {
    const d = apart();
    return d ? [...d.scene.entries, d.entry] : shareStructure(before, show(shown()));
  });
  const chain = createMemo(() => openChain(shown(), options.openPanel()), { equals: sameIds });
  /** The buttons whose panels are out: the open folder's, and those of the panels kept over the drawing. */
  const opened = createMemo(
    () => new Set([...chain(), ...shown().panels.flatMap(({ floating, opener }) => (floating && opener !== undefined ? [opener] : []))]),
    { equals: sameIds }
  );
  const scene = (): Scene => ({
    board: options.board.latest(),
    entries: visible(),
    view: { ...view(), scale: screen().scale },
    pitch: grid.pitch(),
    editing: options.editing(),
    chipsOf
  });
  const workspace = createMemo(() => [options.editing(), options.workspaces()?.active()].join('/'));
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(() => {
    void workspace();
    return new Set<string>();
  });
  const [spawn, setSpawn] = createSignal<{ at: Point; held?: number } | undefined>(() => {
    void workspace();
    return undefined;
  });
  const previewDrag = createMemo(() => (drag()?.carried ? drag() : undefined));
  const band = createMemo(() => {
    const d = previewDrag();
    return d?.type === 'select' ? bandRect(d.start, d.point) : undefined;
  });
  const selection = createMemo(() => (band() ? bandSelection(visible(), band()!) : selected()));
  const sizable = createMemo(() => {
    if (!options.editing() || previewDrag() || selection().size !== 1) {
      return;
    }

    const id = [...selection()][0]!;
    const entry = visible().find((e) => e.frame.tiles.has(id));
    const part = entry?.panel.parts.find((p) => p.id === id);

    if (entry && part) {
      const tile = entry.frame.tiles.get(id)!;
      const v = view();
      const stretched =
        !entry.panel.owner &&
        !entry.panel.floating &&
        partStretch(part).fills &&
        (Math.abs(tile.left - panelPadding) < 0.01 ||
          Math.abs(tile.left + tile.width - (v.width - panelPadding)) < 0.01);

      return { entry, part, handle: resizeHandle(tile, grid.pitch(), v, stretched) };
    }
  });
  const canChooseLooks = () => {
    const part = sizable()?.part;
    return !!part && !part[partData]?.invalid && partLooks(part.kind) !== undefined;
  };
  /** The group whose parts are all that is selected. */
  const selectedGroup = createMemo(() =>
    visible().find(
      ({ panel }) => panel.floating && !panel.pen && !panel.owner && panel.parts.length === selection().size && panel.parts.length > 0 && panel.parts.every(({ id }) => selection().has(id))
    )
  );
  /** Whether what is selected can be made a group: it is none yet, and holds no column's section and nothing of the pen menu. */
  const canGroup = createMemo(
    () =>
      selection().size > 0 &&
      !selectedGroup() &&
      visible().every(({ panel }) => panel.parts.every((part) => !selection().has(part.id) || (!panel.pen && !isSection(part))))
  );
  const lifted = createMemo(() => {
    const d = previewDrag();
    return d?.type === 'part' ? d : undefined;
  });
  /** Whether something new, a part or a kit, is being carried to the board. */
  const isBringing = createMemo(() => {
    const d = previewDrag();
    return !!d && isNew(d);
  });
  const isCarried = (id: string) => !!lifted()?.parts.some((p) => p.id === id);
  /** The folder whose place the panel taken out of it has while it is stretched. */
  const isPanelReplaced = (id: string) => {
    const d = sizing();
    return d?.type === 'size' && d.folder === id;
  };
  const proposal = createMemo(() => {
    const d = previewDrag();
    return d && d.type !== 'size' && d.type !== 'wall' && !isPointOverDiscard(d.point, d) ? landing(d) : undefined;
  });
  const slots = () => proposal()?.slots;
  const rest = () => proposal()?.rest;
  /** Where a dragged panel becomes a tab or a section, and the point of the panel it is held at while it does. */
  const marks = () => proposal()?.marks;
  const docking = createMemo(
    () => {
      const d = marks() && previewDrag();
      return d?.type === 'panel'
        ? { x: d.start.x - d.entry.frame.rect.left, y: d.start.y - d.entry.frame.rect.top, below: d.point.y < nameRoom }
        : undefined;
    },
    { equals: (a, b) => a?.x === b?.x && a?.y === b?.y && a?.below === b?.below }
  );
  /** The panels a drag carries, which move as they are, and whether letting go puts them away. */
  const carriedPanels = createMemo(
    () => {
      const d = previewDrag();
      return d?.type === 'panel' ? { ids: new Set([...draggedPanels(d), ...(d.folder === undefined ? [] : [d.folder])]), scene: d.scene } : undefined;
    },
    { equals: (a, b) => a?.scene === b?.scene }
  );
  const carriedBy = createMemo(() => {
    const d = previewDrag();
    if (d?.type !== 'panel') {
      return undefined;
    }

    return proposal()?.move ?? { x: d.point.x - d.start.x, y: d.point.y - d.start.y };
  });
  /** How far panel `id` shows from its place while it is dragged. */
  const panelMove = (id: string) => (carriedPanels()?.ids.has(id) ? carriedBy() : undefined);
  /** What is drawn as one plate: a panel that is dragged flush to something already shows as it will lie there; see `platesOf`. */
  const plates = createMemo<ReturnType<typeof platesOf>>((before) => {
    const d = previewDrag();
    const { attached, move } = proposal() ?? {};
    const held = d?.type === 'panel' && d.folder === undefined && !d.entry.panel.pen && attached && move;
    return shareStructure(before, held ? platesOf(joinedWhere(visible(), d.entry.panel.id, carriedPanels()!.ids, attached, move)) : platesOf(visible(), carriedPanels()?.ids));
  });
  /** What panel `id` draws the plate of: itself, those that have grown together with it, or nothing where another does. */
  const plateOf = (id: string) => plates().slice(1).find(([first]) => first!.panel.id === id);
  /** What the tiles at the walls are resized by: while something is, only the edge that is held. */
  const edges = createMemo((): WallEdge[] => {
    const d = sizing();

    if (d) {
      return d.type === 'wall' ? [edgeMovedBy(d.edge, edgeSteps(d), d.scene.pitch)] : [];
    }

    return options.editing() || screen().width === 0
      ? []
      : wallEdges({ board: shown(), entries: visible(), pitch: grid.pitch(), view: screen(), stretch: partStretch });
  });
  /** The edge being dragged, which keeps its mark also where the pointer has left it. */
  const heldEdge = createMemo(() => {
    const d = drag();
    return d?.type === 'wall' ? d.edge.id : undefined;
  });
  /** The side or corner by which panel `id` is being stretched. */
  const heldSide = (id: string) => {
    const d = drag();
    return d?.type === 'size' && d.entry.panel.id === id ? panelEdge(d.dirX, d.dirY) : undefined;
  };
  /** The tab that a tap last brought in front, and when. */
  let broughtUp: { id: string; at: number } | undefined;
  const [flashKit, setFlashKit] = createSignal<string>();
  let clearFlash = () => {};
  let clearHold = () => {};
  let clearFrame = () => {};
  const learned = settingsStore.read(editHintSeen);
  const hinted = createMemo<boolean>((prev) => learned || prev || selected().size > 0);

  if (!learned) {
    createEffect(hinted, (value) => {
      if (value) {
        settingsStore.write(editHintSeen, true);
      }
    });
  }

  const editBarSize = () => ({ width: measured.width || 520, height: measured.height || 56 });
  const [barAt, setBarAt] = createSignal(settingsStore.read(editBarPosition));
  const barDrag = createMemo(() => {
    const active = drag();
    return active?.type === 'bar' ? active : undefined;
  });
  const autoBarY = createMemo(() => {
    void workspace();
    const viewport = view();
    const size = untrack(editBarSize);
    const x = Math.max(8, (viewport.width - size.width) / 2);
    const occupied = untrack(visible)
      .filter((e) => !e.panel.owner)
      .flatMap((e) => e.frame.regions);
    let y = 10;

    while (y + size.height < viewport.height) {
      const obstacle = occupied.find((r) => overlap(r, { left: x, top: y, ...size }) > 0);

      if (!obstacle) {
        break;
      }

      y = obstacle.top + obstacle.height + 10;
    }

    return y + size.height < viewport.height ? y : 10;
  });
  const editBarPos = createMemo(() => {
    const size = editBarSize();
    const viewport = view();
    const d = barDrag();

    if (d) {
      return clampEditBar(
        { x: d.origin.x + d.point.x - d.start.x, y: d.origin.y + d.point.y - d.start.y },
        size,
        viewport
      );
    }

    const at = barAt();

    if (at) {
      return clampEditBar({ x: at.x * viewport.width, y: at.y * viewport.height }, size, viewport);
    }

    const x = Math.max(8, (viewport.width - size.width) / 2);

    return clampEditBar({ x, y: autoBarY() }, size, viewport);
  });

  function isPointOverDiscard(point: Point, active = previewDrag()) {
    if (active?.type !== 'part' && !(active?.type === 'panel' && active.fresh) && !(active?.type === 'panel' && options.editing() && active.entry.panel.floating && !active.entry.panel.pen)) {
      return false;
    }

    const rect = discardZone()?.getBoundingClientRect();
    const v = view();
    return insideRect({ x: point.x + v.left, y: point.y + v.top }, rect);
  }

  function local(e: MouseEvent) {
    const v = view();

    return { x: e.clientX - v.left, y: e.clientY - v.top };
  }

  /**
   * Puts `next` on the board, without the sections that are empty now. A panel attached to something that is gone from it
   * stays where `entries` show it.
   */
  function commit(next: Board, entries = visible()) {
    if (next !== options.board.latest()) {
      options.board.set(leftInPlace(tidySections(next, partStretch), entries, view()));
    }
  }

  function begin(e: PointerEvent, gesture: Gesture) {
    if (drag() || e.button !== 0) {
      return;
    }
    e.preventDefault();
    corner = { x: e.clientX - gesture.start.x, y: e.clientY - gesture.start.y };
    setDrag(gesture);

    if (e.isTrusted) {
      // The grip or tab a panel is held by may be drawn anew while it is dragged, but the board stays.
      const holder = options.editing() ? surface() : gesture.type === 'part' || gesture.type === 'bar' ? undefined : layer();
      holder?.setPointerCapture(e.pointerId);
    }

    if (gesture.type === 'select') {
      clearHold = makeTimer(
        () => {
          if (drag()?.pointer === gesture.pointer && !drag()?.carried) {
            setDrag(undefined);
            setSpawn({ at: { x: e.clientX, y: e.clientY }, held: e.pointerId });
          }
        },
        420,
        setTimeout
      );
    }
  }

  function press(e: PointerEvent) {
    const base = start(e);
    const handle = sizable();

    if (handle && insideRect(base.point, handle.handle)) {
      begin(e, {
        ...base,
        entry: handle.entry,
        part: handle.part,
        dirX: handle.handle.dirX,
        dirY: handle.handle.dirY,
        type: 'resize'
      });
      return;
    }

    const target = hit(base.scene.entries, base.point);

    if (target?.part) {
      const pressed = target.part.id;
      const ids = selected().has(pressed) ? selected() : new Set([pressed]);
      const block = selectedBlock(base.scene, ids);
      begin(e, {
        ...base,
        ...block,
        type: 'part',
        pressed,
        grab: grabBlock(block, base.point, grid.pitch()),
        panels: []
      });
    } else if (target) {
      const { grip } = target.entry.frame;
      const over = target.entry.tabs && insideRect(base.point, grip) ? chipAt(chipsOf(target.entry), base.point.x - grip!.left, grip!.width) : undefined;
      startPanelDrag(e, target.entry, over?.id);
    } else {
      begin(e, { ...base, type: 'select' });
    }
  }

  function start(e: PointerEvent) {
    const point = local(e);

    return { point, start: point, pointer: e.pointerId, finger: e.pointerType === 'touch', scene: scene(), carried: false };
  }

  function follow(e: PointerEvent) {
    const d = drag();

    if (!d || d.pointer !== e.pointerId) {
      return;
    }

    if (e.type === 'pointercancel' || e.type === 'lostpointercapture') {
      cancel();
      return;
    }

    if (e.type === 'pointermove' && e.pointerType === 'pen' && e.buttons === 0 && e.pressure === 0) {
      return;
    }

    const point = { x: e.clientX - corner.x, y: e.clientY - corner.y };
    const sizes = d.type === 'wall' || d.type === 'size';
    const carried = d.carried || Math.hypot(point.x - d.start.x, point.y - d.start.y) >= (sizes && !d.finger ? sizeDistance : tapDistance);

    if (carried) {
      clearHold();
    }

    if (e.type === 'pointermove') {
      const next = { ...d, point, carried };

      if (sizes) {
        followNextFrame(next);
        return;
      }

      setDrag(next.type === 'panel' && carried ? aimed(next) : next);
      return;
    }

    const highlighted = d.type === 'select' && d.carried ? selection() : undefined;
    const overDiscard = carried && isPointOverDiscard(point, d);
    cancel();

    if (d.type === 'select') {
      // A stylus release may carry a stale hover coordinate. Commit the last highlighted set verbatim.
      setSelected(
        highlighted ?? (carried ? bandSelection(d.scene.entries, bandRect(d.start, point)) : new Set<string>())
      );

      if (!carried) {
        options.onOpenPanel(undefined);
      }

      return;
    }

    if (d.type === 'bar') {
      const pos = clampEditBar(
        { x: d.origin.x + point.x - d.start.x, y: d.origin.y + point.y - d.start.y },
        editBarSize(),
        view()
      );
      const at = viewFraction(pos, view(), { x: 0, y: 0 });
      setBarAt(at);
      settingsStore.write(editBarPosition, at);

      return;
    }

    if (!carried) {
      if (d.type === 'part' && d.pressed) {
        selectPart(d.pressed);
      } else if (d.type === 'part' && d.spawnAt) {
        drop({ ...d, point: { x: d.spawnAt.x - view().left, y: d.spawnAt.y - view().top } });
      } else if (d.type === 'panel' && d.closes) {
        close(d.closes);
      } else if (d.type === 'panel' && d.fresh) {
        if (d.fresh.at) {
          drop({ ...d, point: { x: d.fresh.at.x - view().left, y: d.fresh.at.y - view().top } });
        }
      } else if (d.type === 'panel') {
        const board = options.board.latest();
        const tab = board.panels.find(({ id }) => id === d.tab);

        if (tab && !tabShown(board, tab)) {
          broughtUp = { id: tab.id, at: e.timeStamp };
        }

        bringUp(d.tab ?? d.entry.panel.id);

        // Its grip stands for the group: with all of its parts chosen it can be copied, kept as a kit or taken apart.
        if (options.editing() && d.tab === undefined) {
          setSelected(new Set(d.entry.panel.parts.map(({ id }) => id)));
        }
      }

      return;
    }

    // A round trip back to the original press must not migrate storage or reorder collisions.
    if (!sizes && !isNew(d) && Math.hypot(point.x - d.start.x, point.y - d.start.y) < tapDistance) {
      return;
    }

    if (overDiscard) {
      if (d.type === 'panel' && !d.fresh && d.entry.panel.floating && options.editing()) {
        const { board } = d.scene;
        const panel = board.panels.find(({ id }) => id === d.entry.panel.id) ?? d.entry.panel;
        const gone = new Set(d.tab === undefined ? stackOf(board, panel).map(({ id }) => id) : [d.tab]);
        const { panels } = d.tab === undefined ? board : removeTab(board, d.tab);
        commit(pruneOwned({ ...board, panels: panels.filter((p) => !gone.has(p.id)) }), d.scene.entries);
        setSelected(new Set<string>());
      } else if (d.type === 'part' && !d.fromBox) {
        putAwayParts(new Set(d.parts.map((p) => p.id)));
      }

      return;
    }

    drop({ ...d, point });
  }

  /** Shows where a drag that stretches something has come to in the next frame, however often the pointer moves until then. */
  function followNextFrame(next: Gesture) {
    clearFrame();
    const frame = requestAnimationFrame(() => setDrag(next));
    clearFrame = () => cancelAnimationFrame(frame);
  }

  function cancel() {
    clearHold();
    clearFrame();
    setDrag(undefined);
  }

  function drop(d: Gesture) {
    const result = landing(d);

    if (!result) {
      return false;
    }
    commit(result.commit(), d.scene.entries);

    // The folder stays over the drawing now, so its button and the pen menu it came from are done.
    if ((d.type === 'panel' || d.type === 'size') && d.folder !== undefined) {
      options.onOpenPanel(undefined);
      options.onClosePenMenu?.();
    }

    if (isNew(d)) {
      if (d.type === 'part' ? d.spawnAt : d.type === 'panel' && d.fresh?.at) {
        setSpawn(undefined);
      } else if (options.catalog() !== undefined) {
        options.onCloseCatalog();
      }
    }

    if (d.type === 'part') {
      if (!d.pressed || !selected().has(d.pressed)) {
        setSelected(new Set<string>());
      }
    }

    return true;
  }

  // Outside edit mode the layer holds the pointer of a panel, and the tray or studio that of a part.
  createEventListener(
    window,
    ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'],
    (e) => {
      if (!options.editing() && (e.type !== 'lostpointercapture' || e.target === layer())) {
        follow(e);
      }
    },
    { capture: true }
  );
  // A hand that comes down for a pinch, or to draw with the pen, may touch an edge first. Only the next press tells.
  createEventListener(
    window,
    'pointerdown',
    (e) => {
      const d = drag();
      if (d?.finger && (d.type === 'wall' || d.type === 'size') && e.pointerId !== d.pointer && !options.editing()) {
        cancel();
      }
    },
    { capture: true }
  );
  // The edge of the tiles at a wall is thin, so that strokes begin right beside it. A finger is not as exact as a pen: one
  // that comes down on the drawing next to the edge takes it.
  createEventListener(
    window,
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch' || drag() || !edges().length || e.target !== options.session.host.canvas?.()) {
        return;
      }

      const point = local(e);
      const edge = edges().find(({ seam, rect }) => seam === undefined && distanceTo(point, rect) <= fingerReach);

      if (edge) {
        e.stopPropagation();
        startWallSize(e, edge);
      }
    },
    { capture: true }
  );
  createEventListener(
    window,
    'keydown',
    (e) => {
      if (e.key === 'Escape' && drag()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      } else if (options.editing() && !drag() && (e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyG') {
        // Over the drawing these keys group layers; here, what is chosen on the board.
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          (e.shiftKey ? ungroupSelected : groupSelected)();
        }
      }
    },
    { capture: true }
  );
  // In live mode, pressing the open canvas (or anything outside the owned panel, its opening chain and any nested
  // popover marked `data-keeps-panel`) dismisses the owned panel and the pen menu without consuming the press so painting starts at once.
  createEventListener(
    window,
    'pointerdown',
    (e) => {
      const target = e.target instanceof Element ? e.target : undefined;
      const id = target?.closest<HTMLElement>('[data-part]')?.dataset.part;

      if (
        options.openPanel() &&
        !options.editing() &&
        !target?.closest('[data-owned], [data-keeps-panel]') &&
        !(id && chain().has(id))
      ) {
        options.onOpenPanel(undefined);
      }

      if (options.penMenu?.() && !options.editing() && !target?.closest('[data-pen-menu], [data-owned], [data-keeps-panel]')) {
        options.onClosePenMenu?.();
      }
    },
    { capture: true }
  );
  // The pen menu goes when the pen that was over it leaves it, as over the drawing it covers what is drawn next. A
  // pressed pen, as one that drags a slider past its end, and a list or popup opened from the menu keep it.
  let entered = false;
  createEffect(
    () => options.penMenu?.(),
    () => {
      entered = false;
    }
  );
  createEventListener(
    window,
    'pointermove',
    (e) => {
      if (options.editing() || !options.penMenu?.() || e.pointerType === 'touch' || e.buttons !== 0) {
        return;
      }

      const point = local(e);
      const away = Math.min(...visible().filter((entry) => entry.called).map(({ frame }) => distanceTo(point, frame.rect)));
      const over = e.target instanceof Element && e.target.closest('[data-keeps-panel], [data-pen-menu]');
      entered ||= away === 0;

      if (entered && !over && away > leaveDistance) {
        options.onClosePenMenu?.();
      }
    },
    { capture: true, passive: true }
  );
  createEffect(
    () => [workspace(), grid.pitch(), options.session.host.size().width, options.session.host.size().height].join('/'),
    cancel
  );
  onCleanup(() => {
    clearHold();
    clearFrame();
    clearFlash();
  });

  /**
   * Drags a panel by its header, or a tab of it. A folder is taken out of its button by it while the board is used, to
   * stay over the drawing. The Close of panel `closes` holds it as the rest of the header does, for a finger that misses the
   * little room beside it, and closes that panel when it is let go where it was pressed. The second press of a double tap on a
   * tab is the tab's, though Close has come under it with the first.
   */
  function startPanelDrag(e: PointerEvent, entry: VisiblePanelEntry, tab?: string, closes?: Panel) {
    const again = broughtUp !== undefined && broughtUp.id === closes?.id && e.timeStamp - broughtUp.at < doubleTapMs;
    const base = { ...start(e), ...(closes && !again && { closes }) };
    const kept = keptFrom(base.scene, entry);
    const { board } = base.scene;
    const member = tab === undefined ? undefined : board.panels.find(({ id }) => id === tab);
    const stored = board.panels.find(({ id }) => id === entry.panel.id);

    if (kept) {
      begin(e, { ...base, ...kept, type: 'panel' });
    } else if (member && entry.tabs) {
      const { stack: _, front: __, ...alone } = member;
      const { rect } = entry.frame;
      const panel = { ...alone, at: viewFraction({ x: rect.left, y: rect.top }, base.scene.view, member.at) };
      begin(e, {
        ...base,
        // The others of the stack stay, which it may be put back among.
        scene: { ...base.scene, entries: show(withoutTab(board, tab!)) },
        type: 'panel',
        entry: heldAt(base.point, entry, panel),
        tab,
        apart: true
      });
    } else if (entry.section && stored) {
      begin(e, {
        ...base,
        scene: { ...base.scene, entries: base.scene.entries.filter((other) => other !== entry) },
        type: 'panel',
        entry: { ...heldAt(base.point, entry, stored), ...(entry.tabs && { tabs: entry.tabs }) },
        apart: true
      });
    } else {
      begin(e, { ...base, type: 'panel', entry });
    }
  }

  /**
   * `panel`, which `entry` shows, by itself as it lies over the drawing. One out of a section has the size it had before, and
   * comes with what it is held by to the pointer, at the same share of its width.
   */
  function heldAt(point: Point, { frame, section }: VisiblePanelEntry, panel: Panel): VisiblePanelEntry {
    const { docked: _, ...free } = panel;
    const entry = container(section ? free : panel, grid.pitch(), view(), options.editing(), [], partStretch);
    const [from, to] = [frame.grip, entry.frame.grip];

    if (!section || !from || !to) {
      return entry;
    }

    const x = point.x - ((point.x - from.left) / from.width) * to.width - to.left;
    const y = point.y - ((point.y - from.top) / from.height) * to.height - to.top;
    return { ...entry, frame: movedFrame(entry.frame, { x, y }) };
  }

  function startPanelSize(e: PointerEvent, entry: VisiblePanelEntry, dirX: -1 | 0 | 1, dirY: 0 | 1) {
    const base = start(e);
    begin(e, { ...base, entry, ...keptFrom(base.scene, entry), type: 'size', dirX, dirY });
  }

  function startWallSize(e: PointerEvent, edge: WallEdge) {
    begin(e, { ...start(e), type: 'wall', edge });
  }

  function titleOf(panel: Panel) {
    // A folded section shows none of the parts that its name may come from.
    const stored = shown().panels.find(({ id }) => id === panel.id) ?? panel;
    return panelTitle(shown(), stored, options.session.tools.library.presets());
  }

  function chipsOf(entry: VisiblePanelEntry) {
    return headerChips(entry, titleOf, options.editing());
  }

  /** Folder `entry` out over the drawing where it lies, on the board of a scene of its own. */
  function keptFrom(scene: Scene, { panel, frame }: VisiblePanelEntry) {
    if (panel.owner === undefined || scene.editing) {
      return undefined;
    }

    const title = panelTitle(scene.board, panel, options.session.tools.library.presets());
    const at = viewFraction({ x: frame.rect.left, y: frame.rect.top }, scene.view, { x: 0, y: 0 });
    const kept = keepFolder(scene.board, panel.owner, title, at);
    return (
      kept && {
        scene: { ...scene, board: kept.board },
        entry: container(kept.panel, scene.pitch, scene.view, false, [], partStretch),
        folder: panel.id
      }
    );
  }

  /** Closes a floating panel, or a folder back to what it was opened from. */
  function close(panel: Panel) {
    if (panel.owner === undefined) {
      commit(closePanel(options.board.latest(), panel.id));
    } else {
      togglePanel(panel.owner);
    }
  }

  /** Shows the tab of floating panel `id`. A section folded for want of room opens, and another one folds for it. */
  function bringUp(id: string) {
    const next = showTab(options.board.latest(), id);
    const panel = next.panels.find((candidate) => candidate.id === id);
    commit(panel && isFolded(id) ? raisePanels(next, stackOf(next, panel).map((member) => member.id)) : next);
  }

  function isFolded(id: string) {
    return !!visible().find((entry) => shows(entry, id))?.folded;
  }

  function togglePanel(id: string) {
    const kept = options.editing() ? undefined : keptPanel(shown(), id);

    // The button of a panel that is out already closes it, or brings its tab in front.
    if (kept) {
      if (tabShown(shown(), kept) && !isFolded(kept.id)) {
        commit(closePanel(options.board.latest(), kept.id));
      } else {
        bringUp(kept.id);
      }

      return;
    }

    options.onOpenPanel(chain().has(id) ? findPart(shown(), id)?.panel.owner : id);
  }

  function selectPart(id: string) {
    const part = findPart(shown(), id)?.part;

    if (!options.editing() || !part) {
      return false;
    }
    setSelected(new Set([id]));

    if (partDefinition(part.kind)?.owned) {
      togglePanel(id);
    }

    return true;
  }

  function keyboard(e: KeyboardEvent) {
    const ids = visible().flatMap((e) => e.panel.parts.map((p) => p.id));

    if (!ids.length) {
      return;
    }

    const at = ids.indexOf([...selected()][0] ?? '');

    if (e.key === 'Enter' || e.key === ' ') {
      selectPart(ids[Math.max(0, at)]!);
    } else if (e.key.startsWith('Arrow')) {
      const direction = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const id = ids[(Math.max(at, 0) + direction + ids.length) % ids.length]!;
      setSelected(new Set([at < 0 ? ids[0]! : id]));
    } else {
      return;
    }
    e.preventDefault();
  }

  function putAwayParts(ids: Set<string>) {
    const { panels, ...rest } = without(scene(), ids);
    const next = pruneOwned({ ...rest, panels: panels.filter(({ docked }) => docked === undefined || !ids.has(docked)) });
    commit(next);
    setSelected(new Set([...selected()].filter((id) => findPart(next, id))));
    const owner = options.openPanel();

    if (owner && !findPart(next, owner)) {
      options.onOpenPanel(undefined);
    }
  }

  function keepSelected() {
    if (!selected().size) {
      return;
    }

    const board = options.board.latest();
    const group = board.panels.find(({ id }) => id === selectedGroup()?.panel.id);
    // A group is kept as it is stored, also where a column shows it in another size.
    const parts = group?.parts ?? selectedBlock(scene(), selected()).parts;
    const floating = group?.floating;
    const label = (kind: string) => kindLabel(kind, options.session.tools.library.presets());
    const name = nameKit(parts, { label, color: options.session.tools.current().color });
    const kit =
      options.kits.findSame(parts, floating) ??
      options.kits.save(
        board,
        { id: 'kept', at: { x: 0, y: 0 }, parts, floating },
        options.kits.uniqueName(name)
      );
    clearFlash();
    setFlashKit(kit.id);
    clearFlash = makeTimer(() => setFlashKit(undefined), 1400, setTimeout);
  }

  /** Makes one group of what is selected, which it leaves selected; nothing for what a group cannot hold. */
  function groupSelected() {
    if (!canGroup()) {
      return;
    }

    const now = scene();
    const next = grouped(now, selected(), newId('panel'), show);

    if (next) {
      commit(pruneOwned(next), now.entries);
    }
  }

  function ungroupSelected() {
    const group = selectedGroup();

    if (group && !group.section) {
      const now = scene();
      const next = ungrouped(now, group.panel.id, show);

      if (next) {
        commit(next, now.entries);
      }
    }
  }

  function duplicateSelected() {
    if (!selected().size) {
      return;
    }

    const block = selectedBlock(scene(), selected());
    const copy = unpackKit(kitOf(shown(), { id: 'copy', at: block.origin, parts: block.parts }, ''));
    place({ ...copy, floating: selectedGroup() && true, span: block.span, panelId: newId('panel'), grab: { x: 0, y: 0 } });
    setSelected(new Set(copy.parts.map((p) => p.id)));
  }

  function cargo(kind: string, span = partDefaultSpan(kind)): Cargo {
    const id = newId('part');
    const defaults = partDefinition(kind)?.owned;
    const panels = defaults?.parts.length
      ? [{ id: newId('panel'), at: { x: 0, y: 0 }, owner: id, parts: unpackKit({ ...defaults, owned: [] }).parts }]
      : [];

    return {
      parts: kind === 'floating' ? [] : [{ id, kind, span, cell: { column: 0, row: 0 } }],
      floating: kind === 'floating' ? true : undefined,
      panels,
      span,
      grab: { x: 0, y: 0 },
      panelId: newId('panel'),
      fromBox: true
    };
  }

  function lift(e: PointerEvent, c: Cargo, spawnAt?: Point) {
    const rect = (e.currentTarget as Element).getBoundingClientRect();
    const grab = computeGrabOffset(
      { x: e.clientX, y: e.clientY },
      rect,
      c.span,
      grid.cell(),
      grid.pitch(),
      !!spawnAt || c.parts.length !== 1
    );
    begin(e, { ...start(e), ...c, grab, spawnAt, type: 'part', fromBox: true });
  }

  /**
   * Takes `kit` out of the box. One of several parts is a group, which goes where any panel does: over the drawing, into a
   * column or among the tabs of another. A single part is a tile, and so are those of a column that was kept with its sections.
   */
  function liftKit(e: PointerEvent, kit: Kit, at?: Point) {
    const { parts, panels, floating } = unpackKit(kit);

    if (parts.length < 2 || parts.some(isSection)) {
      lift(e, { parts, panels, floating, span: partsBounds(kit.parts), grab: { x: 0, y: 0 }, panelId: newId('panel') }, at);
      return;
    }

    const base = start(e);
    const panel: Panel = { id: newId('panel'), at: { x: 0.5, y: 0.5 }, floating: true, parts };
    const entry = container(panel, grid.pitch(), view(), options.editing(), [], partStretch);
    const grip = entry.frame.grip!;
    const by = { x: base.point.x - grip.left - grip.width / 2, y: base.point.y - grip.top - grip.height / 2 };
    const { board } = base.scene;
    begin(e, {
      ...base,
      scene: { ...base.scene, board: { ...board, panels: [...board.panels, ...panels, panel] } },
      type: 'panel',
      entry: { ...entry, frame: movedFrame(entry.frame, by) },
      apart: true,
      fresh: { at }
    });
  }

  function freeSpot(span: Span) {
    const { width, height } = grid.room(span);
    const occupied = visible().flatMap((e) => e.frame.regions);
    const v = view();

    for (let top = grid.pitch(); top + height < v.height; top += grid.pitch()) {
      for (let left = grid.pitch(); left + width < v.width; left += grid.pitch()) {
        if (occupied.every((r) => !overlap(r, { left, top, width, height }))) {
          return { x: left, y: top };
        }
      }
    }

    return { x: v.width / 2, y: v.height / 2 };
  }

  function place(c: Cargo) {
    const point = freeSpot(c.span);
    drop({ ...c, type: 'part', scene: scene(), pointer: 0, start: point, point, carried: true });
  }

  function openSpawn(point: Point) {
    if (!options.editing()) {
      return false;
    }
    cancel();
    setSpawn({ at: point });
    return true;
  }

  return {
    setLayer,
    setEditBar,
    setDiscardZone,
    selection,
    visible,
    sizable,
    chain,
    opened,
    view,
    overlay,
    previewDrag,
    isSizing,
    lifted,
    isBringing,
    slots,
    rest,
    marks,
    docking,
    band,
    editBarPos,
    editBarSize,
    spawn,
    flashKit,
    hinted,
    isCarried,
    isPanelReplaced,
    panelMove,
    boardPlate: () => plates()[0],
    plateOf,
    edges,
    heldEdge,
    heldSide,
    isPointOverDiscard,
    canChooseLooks,
    togglePanel,
    selectPart,
    duplicateSelected,
    keepSelected,
    selectedGroup,
    canGroup,
    groupSelected,
    ungroupSelected,
    putAwaySelected: () => putAwayParts(new Set(selected())),
    onBoardKinds: createMemo(() => new Set(withoutPenMenu(options.board.board()).panels.flatMap((p) => p.parts.map((t) => currentKind(t.kind))))),
    surfaceProps: {
      ref: setSurface,
      onPointerDown: press,
      onPointerMove: follow,
      onPointerUp: follow,
      onPointerCancel: follow,
      onLostPointerCapture: follow,
      onKeyDown: keyboard,
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();

        if (!spawn()) {
          openSpawn({ x: e.clientX, y: e.clientY });
        }
      }
    },
    dragEditBar: (e: PointerEvent) => begin(e, { ...start(e), type: 'bar', origin: editBarPos() }),
    startPanelDrag,
    startPanelSize,
    showTab: bringUp,
    startWallSize,
    closePanel: close,
    panelTitle: titleOf,
    chipsOf,
    startNewPart: (e: PointerEvent, kind: string, at?: Point) => lift(e, cargo(kind), at),
    startKitDrag: liftKit,
    liftExternalPart: (e: PointerEvent, kind: string, span: Span = { columns: 1, rows: 1 }) =>
      lift(e, cargo(kind, span)),
    placeExternalPart: (kind: string, span: Span = { columns: 1, rows: 1 }) => place(cargo(kind, span)),
    putAwayKind: (kind: string) =>
      putAwayParts(
        new Set(
          withoutPenMenu(options.board.latest())
            .panels.flatMap((p) => p.parts.filter((t) => currentKind(t.kind) === kind).map((t) => t.id))
        )
      ),
    closeSpawnMenu: () => setSpawn(undefined),
    ...(paintDebugEnabled
      ? {
          debug: {
            editing: options.editing,
            grid,
            layer,
            overlay,
            view,
            visible,
            shown,
            selection,
            sizable,
            boardSafeArea: () => safeArea(grid.pitch(), shown(), screen(), partStretch),
            isCarried,
            editBarSize,
            openSpawn,
            boardSelectionRect: () => {
              const boxes = visible().flatMap((e) =>
                [...e.frame.tiles].filter(([id]) => selection().has(id)).map(([, r]) => r)
              );
              return boxes.length ? boundsOf(boxes) : undefined;
            },
            isBusy: () => !!untrack(drag),
            setSelected,
            selectPart,
            putAwayParts,
            dispatch: drop,
            scene,
            cargo,
            freeSpot
          }
        }
      : {})
  };
}

/** The room over the pointer, in CSS pixels, for the name of what it carries into a column. */
const nameRoom = 56;

/** How far from the pen menu, in CSS pixels, the pen has left it: past a slip over its edge. */
const leaveDistance = 40;

/** How far, in CSS pixels, a pen or mouse moves an edge before it resizes: a tap on one does nothing, so this is no wait for one. */
const sizeDistance = 2;

/** Whether a drag brings something to the board that was not there. */
const isNew = (drag: Gesture) => (drag.type === 'part' && !!drag.fromBox) || (drag.type === 'panel' && !!drag.fresh);

const sameIds = (a: ReadonlySet<string> | undefined, b: ReadonlySet<string>) => a?.size === b.size && [...b].every((id) => a.has(id));

/** How far beside the edge of the tiles at a wall, in CSS pixels, a finger still takes it. */
const fingerReach = 22;

/** Whether the edit mode's hint was learned on this device. */
const editHintSeen = textSetting(
  settingsKeys.workspace.editHintSeen,
  false,
  (raw) => raw === '1',
  (seen) => (seen ? '1' : '0')
);

/**
 * Where the user last left the Edit bar, as fractions of the view. When the bar comes back, it shifts into the view
 * if it no longer fits. Absent until the bar is first moved.
 */
const editBarPosition = jsonSetting<Point | undefined>(settingsKeys.workspace.editBar, undefined, (stored) => {
  if (stored && typeof stored === 'object' && 'x' in stored && 'y' in stored) {
    const { x, y } = stored;

    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y };
    }
  }

  return undefined;
});
