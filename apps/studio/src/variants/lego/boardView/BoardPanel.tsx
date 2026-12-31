import { paintDebugEnabled } from '@taperpaint/core/paintDebugEnabled';
import { createMemo, For, Show, untrack } from 'solid-js';
import type { BrushPreset } from '../../../features/brush-library';
import type { ToolLoan } from '../../../features/tool-loan';
import { cellsIn, partData, sectionKind, type Panel, type Point, type Rect } from '../board';
import { registerSemanticNode, semanticBoardId, semanticPanelId, semanticPartId } from '../debug/semanticTree';
import { FloatingGrip } from '../FloatingGrip';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { PanelBar, PanelEdges } from '../PanelBar';
import { PartFrame } from '../PartFrame';
import { kindLabel, lookOf, partDefinition, partGrows } from '../parts';
import type { Popup } from '../parts/definition';
import type { VisiblePanelEntry } from '../windows';
import { rectStyle } from './boardGeometry';
import { createOpenerStroke } from './createOpenerStroke';
import { createPartHold } from './createPartHold';
import { Plate, hasCutout } from './Plate';

/** Stable semantic groups and widget mounts. Only true containers draw a local surface. */
export function BoardPanel(props: {
  entry: VisiblePanelEntry;
  /** The entries whose plate it draws, itself among them: nothing where that is drawn with another's or the board's. */
  plate?: VisiblePanelEntry[];
  editing: boolean;
  view: Rect;
  /** Hidden, as something else stands for it. */
  lifted?: boolean;
  /** How far it shows from its place while it is dragged. */
  move?: Point;
  /** It lies over others, and comes to lie beside them when it is let go. */
  over?: boolean;
  /**
   * Letting go makes it a tab or a section. Only its name shows then, so that the marks of that place are seen: over the
   * pointer, which holds the panel at this point of it, clear of a finger, or `below` it at the top of the screen.
   */
  docking?: Point & { below: boolean };
  /** Letting go puts it away. */
  leaving?: boolean;
  isCarried: (id: string) => boolean;
  selection: ReadonlySet<string>;
  /** The buttons whose panels are out. */
  opened: ReadonlySet<string>;
  /** Drags the panel by its grip or header, or the tab of it with that id. */
  onDrag: (e: PointerEvent, entry: VisiblePanelEntry, tab?: string) => void;
  /** Stretches the panel by an edge. */
  onSize: (e: PointerEvent, entry: VisiblePanelEntry, dirX: -1 | 0 | 1, dirY: 0 | 1) => void;
  onShowTab: (id: string) => void;
  onClose: (panel: Panel) => void;
  titleOf: (panel: Panel) => string;
  onSelectPart: (id: string) => boolean;
  onToggleOpen: (id: string) => void;
  /** A part of the pen menu that ends it was used; see `definePart`'s `endsMenu`. */
  onEndMenu?: () => void;
  onPopup: (anchor: Element, popup: Popup, control?: Element | null) => void;
  presets: () => readonly BrushPreset[];
  /** Lends the tool of a part while it is held; see `createToolLoan`. */
  borrowTool?: (drawing?: PointerEvent) => ToolLoan | undefined;
}) {
  const grid = useGrid();
  const hold = createPartHold((drawing) => props.borrowTool?.(drawing));
  const openerStroke = createOpenerStroke();
  const panel = () => props.entry.panel;
  const frame = () => props.entry.frame;
  const relative = (r: Rect) => rectStyle({ ...r, left: r.left - frame().rect.left, top: r.top - frame().rect.top });
  /** The pen menu as it is called, not its plate in Edit layout, or the folder in its place. */
  const called = () => !!props.entry.called;
  /** What it is, with the number of the other tabs that come along. */
  const dockName = () => {
    const others = (props.entry.tabs?.length ?? 1) - 1;
    return props.titleOf(panel()) + (others > 0 ? ` +${others}` : '');
  };
  let panelElement: HTMLDivElement | undefined;

  if (paintDebugEnabled) {
    const panelId = untrack(() => props.entry.panel.id);
    registerSemanticNode({
      id: semanticPanelId(panelId),
      nodeKind: 'panel',
      parentId: semanticBoardId,
      role: 'group',
      name: () => panelLabel(props.entry),
      element: () => panelElement,
      fallbackRect: () => ({
        left: props.view.left + frame().rect.left,
        top: props.view.top + frame().rect.top,
        width: frame().rect.width,
        height: frame().rect.height
      }),
      zTier: () => (panel().owner || called() ? 5 : panel().floating && !props.entry.section ? 2 : 0),
      meta: () => {
        const current = panel();

        return {
          panelId: current.id,
          floating: current.floating === true,
          ...(current.owner !== undefined ? { owner: current.owner } : {}),
          partIds: current.parts.map((part) => part.id),
          origin: { x: props.view.left + frame().origin.x, y: props.view.top + frame().origin.y },
          visible: true
        };
      },
      actions: {}
    });
  }

  return (
    <div
      ref={
        paintDebugEnabled
          ? (element) => {
              panelElement = element;
            }
          : undefined
      }
      class={[styles.panel, (panel().owner !== undefined || called()) && styles.owned]}
      role="group"
      aria-label={panelLabel(props.entry)}
      data-panel={panel().id}
      data-has-cutouts={!props.editing && panel().parts.some((p) => hasCutout(p, grid)) ? '' : undefined}
      data-floating={panel().floating && !called() && !props.entry.section ? '' : undefined}
      data-docked={props.entry.section ? '' : undefined}
      data-empty={!panel().parts.length ? '' : undefined}
      data-owned={panel().owner ? '' : undefined}
      data-pen-menu={called() ? '' : undefined}
      data-lifted={props.lifted ? '' : undefined}
      data-moving={props.move ? '' : undefined}
      data-over={props.move && props.over ? '' : undefined}
      data-docking={props.move && props.docking ? '' : undefined}
      data-leaving={props.move && props.leaving ? '' : undefined}
      style={{
        ...rectStyle(frame().rect),
        transform: props.move ? `translate3d(${props.move.x}px, ${props.move.y}px, 0)` : undefined
      }}
    >
      <Show when={props.plate}>
        {(entries) => <Plate entries={entries()} live={!props.editing} isCarried={props.isCarried} />}
      </Show>
      <Show when={props.move && props.docking}>
        {(at) => (
          <span class={styles.dockName} data-dock-name="" data-below={at().below ? '' : undefined} style={{ left: `${at().x}px`, top: `${at().y}px` }}>
            {dockName()}
          </span>
        )}
      </Show>
      <Show when={frame().grip}>
        {(grip) => (
          <Show
            when={frame().header}
            fallback={<FloatingGrip style={relative(grip())} docked={!!props.entry.section} under={props.entry.under} onDrag={(e) => props.onDrag(e, props.entry)} />}
          >
            <PanelBar
              style={relative(grip())}
              width={grip().width}
              title={props.titleOf(panel())}
              band={!!props.entry.section}
              tabs={props.entry.tabs?.map((tab) => ({ id: tab.id, title: props.titleOf(tab) }))}
              shown={panel().id}
              onDrag={(e, tab) => props.onDrag(e, props.entry, tab)}
              onShow={props.onShowTab}
              onClose={props.editing || !opensAgain(panel()) ? undefined : () => props.onClose(panel())}
            />
          </Show>
        )}
      </Show>
      <Show when={frame().grip && !props.editing && !props.entry.section}>
        <PanelEdges
          across={panel().parts.some((part) => partGrows(part, 'columns'))}
          down={panel().parts.some((part) => partGrows(part, 'rows'))}
          onSize={(e, dirX, dirY) => props.onSize(e, props.entry, dirX, dirY)}
        />
      </Show>
      <Show when={props.editing && panel().pen}>
        <span class={styles.penMenuName}>Pen menu</span>
      </Show>
      <Show when={props.editing && !panel().parts.length && !props.entry.folded}>
        <span class={styles.emptyPanel}>Drop parts here</span>
      </Show>
      <For each={panel().parts} keyed={(part) => part.id}>
        {(part) => {
          // The lifted part, or a carried block's parts, show only where they would land.
          const rect = () => frame().tiles.get(part().id)!;
          /** The cells it shows with, which need not be whole where it was stretched: what is in it has all its pixels. */
          const span = createMemo(() => ({ columns: cellsIn(rect().width, grid.pitch()), rows: cellsIn(rect().height, grid.pitch()) }), {
            equals: (a, b) => a?.columns === b.columns && a.rows === b.rows
          });
          const look = () => lookOf(part(), grid.room(span()));
          let partElement: HTMLDivElement | undefined;
          const isLifted = () => props.isCarried(part().id);
          const isSelected = () => props.editing && !isLifted() && props.selection.has(part().id);
          const partName = () => kindLabel(part().kind, props.presets?.() ?? []);

          if (paintDebugEnabled) {
            const panelId = untrack(() => props.entry.panel.id);
            const partId = untrack(() => part().id);
            registerSemanticNode({
              id: semanticPartId(partId),
              nodeKind: 'part',
              parentId: semanticPanelId(panelId),
              get role() {
                return props.editing ? 'button' : 'group';
              },
              name: partName,
              element: () => partElement,
              fallbackRect: () => {
                const box = rect();

                return { ...box, left: props.view.left + box.left, top: props.view.top + box.top };
              },
              meta: () => {
                const current = part();
                const currentPanel = panel();
                const definition = partDefinition(current.kind);

                return {
                  partId: current.id,
                  panelId: currentPanel.id,
                  kind: current.kind,
                  cell: {
                    column: current.cell.column || 0,
                    row: current.cell.row || 0,
                    columns: current.span.columns,
                    rows: current.span.rows
                  },
                  look: look() ?? null,
                  floating: currentPanel.floating === true,
                  ...(currentPanel.owner !== undefined ? { owner: currentPanel.owner } : {}),
                  visible: true,
                  selected: isSelected(),
                  carried: isLifted(),
                  open: props.opened.has(current.id),
                  hasPopup: definition?.opens === true,
                  invalid: Boolean(current[partData]?.invalid)
                };
              },
              property: () => partDefinition(part().kind)?.property,
              get actions() {
                const current = part();
                const definition = partDefinition(current.kind);

                if (current[partData]?.invalid || isLifted()) {
                  return {};
                }

                const togglePanel = () => {
                  if (props.editing) {
                    return props.onSelectPart(partId);
                  }

                  props.onToggleOpen(partId);
                };

                return {
                  ...(definition?.owned && { onOpen: togglePanel, togglePanel }),
                  ...(definition?.opens &&
                    !props.editing && {
                      openPopup: (...args: unknown[]) => {
                        if (args.length || !partElement) {
                          return false;
                        }

                        props.onPopup(partElement, { kind: 'part', partKind: current.kind }, null);
                        return true;
                      }
                    })
                };
              }
            });
          }

          return (
            <div
              ref={
                paintDebugEnabled
                  ? (element) => {
                      partElement = element;
                    }
                  : undefined
              }
              class={styles.part}
              role={props.editing ? 'button' : undefined}
              id={'lego-tile-' + part().id}
              aria-label={props.editing ? partName() : undefined}
              aria-pressed={props.editing ? (isSelected() ? 'true' : 'false') : undefined}
              data-part={part().id}
              data-cutout={!props.editing && hasCutout(part(), grid) ? '' : undefined}
              data-stroke-area={!props.editing && partDefinition(part().kind)?.takesPoint ? '' : undefined}
              data-section={part().kind === sectionKind ? '' : undefined}
              data-lifted={isLifted() ? '' : undefined}
              data-open={props.opened.has(part().id) ? '' : undefined}
              data-selected={isSelected() ? '' : undefined}
              style={relative(rect())}
              onPointerDown={(event) => {
                const definition = partDefinition(part().kind);
                if (!props.editing && !called() && definition?.lends) {
                  hold(event);
                } else if (!props.editing && (definition?.owned || definition?.opens)) {
                  openerStroke(event);
                }
              }}
              onClick={(event) => {
                if (called() && partDefinition(part().kind)?.endsMenu && event.target.closest('button')) {
                  props.onEndMenu?.();
                }
              }}
            >
              <PartFrame
                class={styles.content}
                mode={props.editing ? 'edit' : 'live'}
                kind={part().kind}
                missing={!!part()[partData]?.invalid}
                span={span()}
                look={look()}
                onPopup={props.onPopup}
                open={props.opened.has(part().id)}
                onOpen={() => props.onToggleOpen(part().id)}
              />
            </div>
          );
        }}
      </For>
    </div>
  );
}

function panelLabel({ panel, section }: VisiblePanelEntry) {
  return panel.pen
    ? 'Pen menu'
    : panel.owner
      ? 'Folder panel'
      : section
        ? 'Docked panel'
        : panel.floating
          ? 'Floating panel'
          : 'Tool panel';
}

/**
 * Whether a closed panel can be opened again, by the button it was taken out of. Another one, such as a tile of a column
 * that has become a tab, would be lost, so it has no Close: it is dragged elsewhere, or put away in the layout editor.
 */
function opensAgain({ owner, opener }: Panel) {
  return owner !== undefined || opener !== undefined;
}
