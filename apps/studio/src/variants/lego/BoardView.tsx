import { paintDebugEnabled } from '@taperpaint/core/paintDebugEnabled';
import { createEffect, createMemo, For, onSettled, Show, useContext } from 'solid-js';
import { isViewMeasured } from '../../features/camera';
import type { PaintSession } from '../../features/session';
import { PickerResizing } from '../../shared/ui/createPickerPixels';
import { findPart, ownedPanel, partData, type Point, type Rect, type Span } from './board';
import { DiscardCapsule, LayoutEditorBar } from './boardView/BoardEditChrome';
import { insideRect, rectStyle, resizeAxis } from './boardView/boardGeometry';
import type { Gesture } from './boardView/boardInteraction';
import { BoardPanel } from './boardView/BoardPanel';
import { createBoardInteraction } from './boardView/createBoardInteraction';
import { DragGhost } from './boardView/DragGhost';
import { Plate } from './boardView/Plate';
import { WallEdges } from './boardView/WallEdges';
import { registerSemanticNode, semanticBoardId, semanticOverlayId } from './debug/semanticTree';
import type { FileCommandSet } from './FileMenu';
import { FaceBoardContext } from './GpuFace';
import type { createKits } from './kits';
import styles from './LegoStudio.module.css';
import { partDefinition } from './parts';
import type { Popup } from './parts/definition';
import { PartsTray, type CatalogTarget, type MenuSessionSections } from './PartsTray';
import { RegionBoundary } from './RegionBoundary';
import { SpawnMenu, spawnMenuRect } from './SpawnMenu';
import { upright } from './wallRuns';
import type { BoardStore, WorkspaceControls } from './workspaces';

type BoardOperatorResult = ReturnType<PaintSession['commands']['operators']['dispatch']> | void;

/** Full-size board and its edit surface, catalog and menus. Widgets keep their identity through a drag. */
export function BoardView(props: {
  board: BoardStore;
  /** The workspaces whose active board `board` is; a switch drops what is being dragged, the selection and menus. */
  workspaces?: WorkspaceControls;
  kits: ReturnType<typeof createKits>;
  session: {
    host: Pick<PaintSession['host'], 'size'> & Partial<Pick<PaintSession['host'], 'developer' | 'canvas'>>;
    tools: Pick<PaintSession['tools'], 'library' | 'current'>;
    /** Without them, parts that choose a tool only do so for good. */
    commands?: Pick<PaintSession['commands'], 'borrowTool'>;
  };
  editing: boolean;
  /** Which section the unified Options & Parts dialog is open on, or `undefined` while closed. */
  catalog: CatalogTarget | undefined;
  /** The drawing's file commands for the dialog's File section, guarded by the host. */
  files: FileCommandSet;
  /** The session's own settings in the Menu; see `PartsTray`. */
  menuSections?: MenuSessionSections;
  onOpenCatalog: (target: CatalogTarget) => BoardOperatorResult;
  onCloseCatalog: () => void;
  /** Enters layout edit mode (from Menu → Interface → Edit layout). */
  onEnterEdit: () => BoardOperatorResult;
  /** Exits layout edit mode (from the floating Edit bar's Done button). */
  onExitEdit: () => BoardOperatorResult;
  /** The swatch whose panel is open; the panels of the swatches it lies in show too. */
  openPanel: string | undefined;
  onOpenPanel: (owner: string | undefined) => void;
  /** Where the pen menu is open, in board pixels. */
  penMenu?: Point;
  onClosePenMenu?: () => void;
  /** Shows or hides the pen menu's plate while the layout is edited. */
  onEditPenMenu?: () => void;
  /** Positions a popup at anchor. Only its opening control is exempt from outside-press dismissal. */
  onPopup: (anchor: Element, popup: Popup, control?: Element | null) => void;
  /** Where the control that opens the Menu lies, in client pixels. */
  menuAnchor?: () => Rect | undefined;
  /** Receives the board's commands for other surfaces once it is made, and `undefined` when it is disposed. */
  ref?: (controls: BoardControls | undefined) => void;
}) {
  const interaction = createBoardInteraction({
    board: props.board,
    workspaces: () => props.workspaces,
    kits: props.kits,
    session: props.session,
    editing: () => props.editing,
    catalog: () => props.catalog,
    openPanel: () => props.openPanel,
    onOpenPanel: (owner) => props.onOpenPanel(owner),
    penMenu: () => props.penMenu,
    onClosePenMenu: () => props.onClosePenMenu?.(),
    onCloseCatalog: () => props.onCloseCatalog()
  });

  // GPU faces lay out from anchor rects; moving panels, drag previews and the Edit bar change no anchor size.
  const faceBoard = useContext(FaceBoardContext);
  createEffect(
    () => [interaction.visible(), interaction.selection(), interaction.previewDrag()?.type],
    () => {
      faceBoard?.invalidate();
    }
  );

  const measured = () => isViewMeasured(props.session.host.size());

  let boardLayerElement: HTMLDivElement | undefined;
  const openLooksPopup = () => {
    const id = interaction.sizable()?.part.id;
    const scope = paintDebugEnabled ? interaction.debug?.layer() : undefined;
    const element = id
      ? ((scope ?? document).querySelector(`[data-part="${CSS.escape(id)}"]`) ??
        document.querySelector(`[data-part="${CSS.escape(id)}"]`))
      : undefined;
    if (id && element && interaction.canChooseLooks()) {
      props.onPopup(element, { kind: 'looks', id });
      return true;
    }

    return false;
  };

  if (paintDebugEnabled) {
    registerSemanticNode({
      id: semanticBoardId,
      nodeKind: 'board',
      role: 'region',
      name: () => 'Tool board',
      element: () => boardLayerElement,
      fallbackRect: () => {
        const view = interaction.view();
        return { left: view.left, top: view.top, width: view.width, height: view.height };
      },
      meta: () => ({
        editing: props.editing,
        carrying: interaction.lifted()?.carried === true,
        openPanel: props.openPanel ?? null
      }),
      actions: {
        openSpawnMenu: (point: Point) =>
          props.editing &&
          !!interaction.debug &&
          !interaction.debug.isBusy() &&
          Number.isFinite(point?.x) &&
          Number.isFinite(point?.y) &&
          insideRect(point, interaction.view()) &&
          interaction.debug.openSpawn(point),
        enterEdit: () => props.onEnterEdit(),
        exitEdit: () => props.onExitEdit(),
        openCatalog: (target: CatalogTarget = 'parts') => props.onOpenCatalog(target),
        closeCatalog: () => props.onCloseCatalog(),
        openPanel: (owner?: unknown) => {
          if (owner !== undefined) {
            if (typeof owner !== 'string' || interaction.isCarried(owner)) {
              return false;
            }

            const visibleBoard = { panels: interaction.visible().map(({ panel }) => panel) };
            const found = findPart(visibleBoard, owner);
            if (
              !found ||
              found.part[partData]?.invalid ||
              !partDefinition(found.part.kind)?.owned ||
              (!props.editing && !ownedPanel(props.board.latest(), owner))
            ) {
              return false;
            }
          }

          props.onOpenPanel(owner);
          return true;
        }
      }
    });
  }

  // Handed out once the board has settled, not while it renders: the host keeps the controls in a signal.
  onSettled(() => {
    props.ref?.({
      lift: interaction.liftExternalPart,
      place: interaction.placeExternalPart,
      putAway: interaction.putAwayKind,
      carrying: () => interaction.lifted()?.carried === true,
      ...(paintDebugEnabled && interaction.debug
        ? {
            debug: {
              ...interaction.debug,
              openLooksPopup
            }
          }
        : {})
    });

    return () => props.ref?.(undefined);
  });

  const previewOffset = createMemo(() => {
    const view = interaction.view();
    const overlay = interaction.overlay();

    return { x: view.left - overlay.x, y: view.top - overlay.y };
  });
  const carried = createMemo(() => {
    const d = interaction.previewDrag();
    return d?.type === 'panel' || d?.type === 'part' ? d : undefined;
  });
  /** The box and the menu of parts are out of the way while something is carried to the board. */
  const isCarrying = () => interaction.lifted()?.carried === true || interaction.isBringing();
  const discardDrag = () => {
    const d = carried();
    return d?.type === 'part' || (d?.type === 'panel' && (d.fresh || (props.editing && d.entry.panel.floating && !d.entry.panel.pen))) ? d : undefined;
  };
  return (
    <PickerResizing value={interaction.isSizing}>
      <div
        ref={
          paintDebugEnabled
            ? (element) => {
                boardLayerElement = element;
                interaction.setLayer(element);
              }
            : interaction.setLayer
        }
        class={styles.board}
        role="region"
        aria-label="Tool board"
        data-view={measured() ? undefined : 'unmeasured'}
        data-editing={props.editing ? '' : undefined}
        data-carrying={interaction.lifted()?.carried ? '' : undefined}
        data-dragging={dragCursor(interaction.previewDrag())}
        data-sizing={interaction.isSizing() ? '' : undefined}
      >
        <Plate
          entries={interaction.boardPlate()}
          view={props.session.host.size()}
          live={!props.editing}
          isCarried={interaction.isCarried}
        />
        <WallEdges edges={interaction.edges()} held={interaction.heldEdge()} onSize={interaction.startWallSize} />
        <For each={interaction.visible()} keyed={(entry) => entry.panel.id}>
          {(entry) => (
            <BoardPanel
              entry={entry()}
              plate={interaction.plateOf(entry().panel.id)}
              editing={props.editing}
              view={interaction.view()}
              lifted={interaction.isPanelReplaced(entry().panel.id)}
              move={interaction.panelMove(entry().panel.id)}
              over={!!interaction.rest()}
              docking={interaction.docking()}
              leaving={!!discardDrag() && interaction.isPointOverDiscard(discardDrag()!.point)}
              isCarried={interaction.isCarried}
              selection={interaction.selection()}
              opened={interaction.opened()}
              onDrag={interaction.startPanelDrag}
              held={interaction.heldSide(entry().panel.id)}
              onSize={interaction.startPanelSize}
              onShowTab={interaction.showTab}
              onClose={interaction.closePanel}
              titleOf={interaction.panelTitle}
              chipsOf={interaction.chipsOf}
              onSelectPart={interaction.selectPart}
              onToggleOpen={interaction.togglePanel}
              onEndMenu={() => props.onClosePenMenu?.()}
              onPopup={props.onPopup}
              presets={props.session.tools.library.presets}
              borrowTool={props.session.commands?.borrowTool}
            />
          )}
        </For>
        <Show when={interaction.rest()}>
          {(rect) => <div class={styles.resting} data-resting-place="" style={rectStyle(rect())} />}
        </Show>
        <For each={interaction.marks()} keyed={false}>
          {(mark) => (
            <div class={styles.dockMark} data-dock-mark={mark().line ? 'line' : 'area'} style={rectStyle(mark().rect)} />
          )}
        </For>
        <Show when={props.editing}>
          <div
            class={styles.editSurface}
            data-edit-surface=""
            role="group"
            aria-label="Edit board tiles"
            tabindex={0}
            aria-owns={interaction
              .visible()
              .flatMap(({ panel }) => panel.parts.map(({ id }) => 'lego-tile-' + id))
              .join(' ')}
            aria-activedescendant={interaction.sizable() ? 'lego-tile-' + interaction.sizable()!.part.id : undefined}
            {...interaction.surfaceProps}
          >
            <Show when={!interaction.hinted() && !interaction.previewDrag() && props.catalog === undefined}>
              <p class={styles.editHint} role="status">
                Tap a part to select it · drag to move · long press for quick menu
              </p>
            </Show>
            <Show when={interaction.band()}>
              {(r) => <div data-selection-band="" class={styles.band} style={rectStyle(r())} />}
            </Show>
            <Show when={interaction.sizable()}>
              {(s) => (
                <span
                  class={styles.corner}
                  aria-label="Resize"
                  data-resize-axis={resizeAxis(s().handle)}
                  style={rectStyle(s().handle)}
                />
              )}
            </Show>
          </div>
        </Show>
      </div>
      <For each={interaction.slots()} keyed={false}>
        {(slot) => (
          <div
            class={styles.landing}
            data-landing-slot=""
            style={rectStyle({ ...slot(), left: slot().left + previewOffset().x, top: slot().top + previewOffset().y })}
          />
        )}
      </For>
      <Show when={props.editing && props.catalog === undefined && !carried() && interaction.editBarPos()}>
        {(pos) => {
          let editBarElement: HTMLElement | undefined;
          if (paintDebugEnabled) {
            registerSemanticNode({
              id: semanticOverlayId('editBar'),
              nodeKind: 'overlay',
              role: 'toolbar',
              name: () => 'Edit layout',
              element: () => editBarElement,
              fallbackRect: () => {
                const origin = interaction.overlay();
                const currentPos = pos();
                const size = interaction.debug?.editBarSize();
                return size
                  ? {
                      left: origin.x + currentPos.x,
                      top: origin.y + currentPos.y,
                      width: size.width,
                      height: size.height
                    }
                  : null;
              },
              zTier: () => 930,
              meta: () => {
                const currentPos = pos();
                return {
                  overlay: 'editBar',
                  kind: 'bar',
                  selectedIds: [...interaction.selection()],
                  looks: interaction.canChooseLooks(),
                  kept: !!interaction.flashKit(),
                  pos: { x: currentPos.x, y: currentPos.y }
                };
              },
              ready: () => editBarElement !== undefined,
              actions: {
                openLooks: openLooksPopup,
                putAway: interaction.putAwaySelected,
                group: interaction.groupSelected,
                ungroup: interaction.ungroupSelected,
                duplicate: interaction.duplicateSelected,
                keep: interaction.keepSelected,
                openParts: () => props.onOpenCatalog('parts'),
                onDone: () => props.onExitEdit(),
                close: () => props.onExitEdit()
              }
            });
          }

          const setEditBarRef = paintDebugEnabled
            ? (element: HTMLElement) => {
                editBarElement = element;
                interaction.setEditBar(element);
              }
            : interaction.setEditBar;

          return (
            <LayoutEditorBar
              ref={setEditBarRef}
              pos={pos()}
              onDrag={interaction.dragEditBar}
              selected={interaction.selection().size > 0}
              kept={!!interaction.flashKit()}
              canGroup={interaction.canGroup()}
              canUngroup={!!interaction.selectedGroup() && !interaction.selectedGroup()!.section}
              onGroup={interaction.groupSelected}
              onUngroup={interaction.ungroupSelected}
              looks={interaction.canChooseLooks()}
              onDuplicate={interaction.duplicateSelected}
              onKeep={interaction.keepSelected}
              onLooks={openLooksPopup}
              onPutAway={interaction.putAwaySelected}
              onOpenParts={() => props.onOpenCatalog('parts')}
              penMenu={props.penMenu !== undefined}
              onPenMenu={() => props.onEditPenMenu?.()}
              onDone={() => props.onExitEdit()}
            />
          );
        }}
      </Show>

      <Show when={discardDrag()}>
        {(current) => {
          let discardElement: HTMLElement | undefined;
          const fromBox = () => interaction.isBringing();
          if (paintDebugEnabled) {
            registerSemanticNode({
              id: semanticOverlayId('discardCapsule'),
              nodeKind: 'overlay',
              role: 'status',
              name: () => (fromBox() ? 'Drop to cancel' : 'Drop to put away'),
              element: () => discardElement,
              zTier: () => 955,
              meta: () => ({
                overlay: 'discardCapsule',
                kind: 'bar',
                fromBox: fromBox(),
                over: interaction.isPointOverDiscard(current().point)
              }),
              ready: () => discardElement !== undefined,
              actions: {}
            });
          }

          const setDiscardRef = paintDebugEnabled
            ? (element: HTMLElement) => {
                discardElement = element;
                interaction.setDiscardZone(element);
              }
            : interaction.setDiscardZone;

          return (
            <DiscardCapsule
              ref={setDiscardRef}
              fromBox={fromBox()}
              over={interaction.isPointOverDiscard(current().point)}
            />
          );
        }}
      </Show>

      <Show when={interaction.lifted()}>
        {(current) => (
          <DragGhost
            drag={current()}
            offset={previewOffset()}
            overDiscard={interaction.isPointOverDiscard(current().point)}
          />
        )}
      </Show>

      <RegionBoundary
        name="Menu"
        shown={props.catalog !== undefined}
        onClose={() => props.onCloseCatalog()}
      >
        <PartsTray
          pointerSettings={props.session.host.developer}
          open={props.catalog !== undefined}
          initial={props.catalog}
          anchor={props.menuAnchor?.()}
          onAddParts={() => props.onOpenCatalog('parts')}
          away={isCarrying()}
          presets={props.session.tools.library.presets}
          kits={props.kits}
          files={props.files}
          session={props.menuSections}
          onBoard={interaction.onBoardKinds()}
          flashKit={interaction.flashKit()}
          onLift={(event, kind) => interaction.startNewPart(event, kind)}
          onLiftKit={(event, kit) => interaction.startKitDrag(event, kit)}
          onReset={() => props.board.reset()}
          workspaces={props.workspaces}
          onEditLayout={() => props.onEnterEdit()}
          onClose={() => props.onCloseCatalog()}
        />
      </RegionBoundary>

      <Show when={props.editing && interaction.spawn()}>
        {(open) => {
          let spawnElement: HTMLElement | undefined;
          if (paintDebugEnabled) {
            registerSemanticNode({
              id: semanticOverlayId('spawnMenu'),
              nodeKind: 'overlay',
              role: 'dialog',
              name: () => 'Add part',
              element: () => spawnElement,
              rect: () => spawnMenuRect(spawnElement),
              fallbackRect: () => {
                const at = open().at;
                return {
                  left: at.x - spawnRingFallbackRadius,
                  top: at.y - spawnRingFallbackRadius,
                  width: spawnRingFallbackRadius * 2,
                  height: spawnRingFallbackRadius * 2
                };
              },
              zTier: () => 940,
              meta: () => ({
                overlay: 'spawnMenu',
                kind: 'menu',
                at: { x: open().at.x, y: open().at.y },
                hidden: interaction.lifted()?.carried === true,
                held: open().held !== undefined
              }),
              ready: () => spawnElement !== undefined,
              actions: {
                close: interaction.closeSpawnMenu
              }
            });
          }

          return (
            <RegionBoundary name="The part menu" onClose={interaction.closeSpawnMenu}>
              <SpawnMenu
                debugRef={
                  paintDebugEnabled
                    ? (element) => {
                        spawnElement = element;
                      }
                    : undefined
                }
                at={{ x: open().at.x - interaction.overlay().x, y: open().at.y - interaction.overlay().y }}
                pressedAt={open().at}
                held={open().held}
                view={props.session.host.size()}
                hidden={isCarrying()}
                presets={props.session.tools.library.presets}
                kits={props.kits}
                onLift={(event, kind) => interaction.startNewPart(event, kind, open().at)}
                onLiftKit={(event, kit) => interaction.startKitDrag(event, kit, open().at)}
                onClose={interaction.closeSpawnMenu}
              />
            </RegionBoundary>
          );
        }}
      </Show>
    </PickerResizing>
  );
}

/** The board's commands for surfaces other than its own panels and catalog; see `BoardView`'s `ref`. */
export type BoardControls = {
  /**
   * Lifts a new part of `kind` and `span` (one cell by default) for the press `event`, as a part taken from the
   * catalog: it follows the pointer and lands where it is let go, on a plate or as a new one, in edit mode or not. The
   * press's `currentTarget` is where the part is held from. The caller keeps the pointer's events coming, as by
   * capturing it.
   */
  lift: (event: PointerEvent, kind: string, span?: Span) => void;
  /**
   * Puts a new part of `kind` and `span` (one cell by default) on the board at once, on a plate of its own where it
   * covers no other panel (see `freeSpot`), as the keyboard's way to do what `lift` does by dragging.
   */
  place: (kind: string, span?: Span) => void;
  /** Takes every part of `kind` off the board, with the panels only it opened. */
  putAway: (kind: string) => void;
  /** Whether a lifted part is being carried, having moved off where it was pressed; reactive. */
  carrying: () => boolean;
  /** Dev-only live board inspection accessors and reducer dispatch; omitted in production builds. */
  debug?: BoardDebugBridge;
};

/** Dev-only live accessors into `createBoardInteraction`, reading existing state without duplicating signals. */
export type BoardDebugBridge = NonNullable<ReturnType<typeof createBoardInteraction>['debug']> & {
  /** Opens the Look chooser popup for the single selected look-capable part, matching the layout bar's Look button. */
  openLooksPopup: () => boolean;
};

/** The pointer over the board while the layer holds it for a drag; see `LegoStudio.module.css`. */
function dragCursor(drag: Gesture | undefined) {
  switch (drag?.type) {
    case 'panel':
      return 'move';
    case 'size':
      return drag.dirY === 0 ? 'x' : resizeAxis({ dirX: drag.dirX, dirY: drag.dirY });
    case 'wall':
      return drag.edge.seam === undefined && upright(drag.edge.run.wall) ? 'x' : 'y';
    default:
      return undefined;
  }
}

/** Fallback hit-box radius around `SpawnMenu`'s anchor when unlaid-out in jsdom. */
const spawnRingFallbackRadius = 84;
