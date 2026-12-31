import { findPart, newId, ownedPanel, pruneOwned, type Attachment, type Board, type Panel, type Point } from './board';
import { kitOf, sameLayout, unpackKit } from './kits';
import { docked, sectionOf } from './sectionFit';

/*
 * Panels kept open over the drawing: a folder taken out of its button stays as a floating panel of the board, and
 * floating panels put on one another share a place as tabs, over the drawing or in a section of a column. Every function
 * gives a new board and leaves its own alone.
 */

/** The panels of `panel`'s stack in the order of their tabs, or `panel` alone. All that lie in one section are one stack. */
export function stackOf(board: Board, panel: Panel): readonly Panel[] {
  const section = sectionOf(board, panel);

  if (section) {
    return docked(board, section.id);
  }

  return panel.stack === undefined ? [panel] : board.panels.filter((other) => other.stack === panel.stack && !sectionOf(board, other));
}

/** Whether `panel` is seen: by itself, or as the tab in front of its stack. */
export function tabShown(board: Board, panel: Panel) {
  const stack = stackOf(board, panel);
  return (stack.find(({ front }) => front) ?? stack[0]) === panel;
}

/** Puts the tab of panel `id` in front of its stack. */
export function showTab(board: Board, id: string): Board {
  const panel = board.panels.find((candidate) => candidate.id === id);
  return !panel || tabShown(board, panel) ? board : inFront(board, id);
}

/** Puts panels `ids` last, as those used last: they lie over the others, and their section is the last to fold. */
export function raisePanels(board: Board, ids: readonly string[]): Board {
  return raise(board, ids, (panel) => panel);
}

/** Moves panels `ids` to `at`, over the other floating ones, `attached` to what they lie at there. Those of a stack must all be given. */
export function movePanels(board: Board, ids: readonly string[], at: Point, attached?: Attachment): Board {
  return raise(board, ids, (panel) => placedAt(panel, at, attached));
}

/** Takes panel `id` out of its stack to a place of its own at `at`. What was attached to the stack stays so. */
export function takeOut(board: Board, id: string, at: Point, attached?: Attachment): Board {
  return settle(raise(rehung(board, [id]), [id], (panel) => placedAt(alone(panel), at, attached)));
}

/**
 * `board` as the others of the stack of panel `id` show while it is dragged out of it: a last one is still of the stack, so
 * that it keeps its header, where the tab may be put back.
 */
export function withoutTab(board: Board, id: string): Board {
  const { panels, ...rest } = rehung(board, [id]);
  return { ...rest, panels: panels.filter((panel) => panel.id !== id) };
}

/** `board` without panel `id`, one tab of a stack. */
export function removeTab(board: Board, id: string): Board {
  return settle(withoutTab(board, id));
}

/** `panel` over the drawing in the place `at`, attached to nothing but `attached`. */
export function placedAt(panel: Panel, at: Point, attached?: Attachment): Panel {
  const { attached: _, docked: __, ...rest } = panel;
  return { ...rest, at, ...(attached && { attached }) };
}

/**
 * Puts panels `ids` with panel `target` as tabs, before the tab that is number `index` among those not moved, and the
 * one of them that showed in front. Tabs of one stack change their order so.
 */
export function stackPanels(board: Board, ids: readonly string[], target: string, index: number): Board {
  const host = board.panels.find(({ id }) => id === target);
  const moving = board.panels.filter(({ id }) => ids.includes(id));
  const shown = moving.find((panel) => tabShown(board, panel)) ?? moving[0];

  if (!host || !shown) {
    return board;
  }

  const stack = host.stack ?? newId('stack');
  const staying = stackOf(board, host).filter(({ id }) => !ids.includes(id));
  const at = Math.max(0, Math.min(index, staying.length));
  const tabs = [...staying.slice(0, at), ...moving, ...staying.slice(at)];
  const place = sectionOf(board, host) && { docked: host.docked };
  const joined = new Map(tabs.map((panel) => [panel.id, { ...placedAt(alone(panel), host.at, host.attached), stack, ...place }]));
  const { panels } = rehung(board, ids);
  return settle(
    inFront({ ...board, panels: [...panels.filter(({ id }) => !joined.has(id)), ...joined.values()] }, shown.id)
  );
}

/**
 * Takes the folder that part `opener` opens out over the drawing: a copy of it named `title` floats at `at`, and the
 * folder waits in its button. The copy lies on the shown workspace, also when the button is in the pen menu, which all
 * workspaces share. Gives the new panel with the board, or nothing without a folder.
 */
export function keepFolder(board: Board, opener: string, title: string, at: Point) {
  const folder = ownedPanel(board, opener);

  if (!folder) {
    return undefined;
  }

  const { parts, panels } = unpackKit(kitOf(board, folder, title));
  const panel: Panel = { id: newId('panel'), at, floating: true, title, opener, parts };
  return { panel, board: { ...board, panels: [...board.panels, ...panels, panel] } };
}

/** The panel taken out of part `opener`'s folder, if it is on the board. */
export function keptPanel(board: Board, opener: string) {
  return board.panels.find((panel) => panel.floating && panel.opener === opener);
}

/**
 * Closes floating panel `id`. The folder it was taken out of takes over the sizes and the parts it was left with, so that it
 * opens as it was closed.
 */
export function closePanel(board: Board, id: string): Board {
  const panel = board.panels.find((candidate) => candidate.id === id);

  if (!panel) {
    return board;
  }

  const folder = panel.opener !== undefined && findPart(board, panel.opener) ? ownedPanel(board, panel.opener) : undefined;
  const changed = folder && panel.parts.length > 0 && sameLayout(folder.parts) !== sameLayout(panel.parts);
  const panels = rehung(board, [id]).panels.flatMap((candidate) =>
    candidate.id === id ? [] : candidate === folder && changed ? [{ ...folder, parts: panel.parts }] : [candidate]
  );
  return settle(pruneOwned({ ...board, panels }));
}

/** What is attached to one of `ids` that leaves a stack is attached to a tab that stays there, so it stays with the stack. */
function rehung(board: Board, ids: readonly string[]): Board {
  const staying = (id: string) => {
    const host = board.panels.find((panel) => panel.id === id);
    return host && stackOf(board, host).find((member) => !ids.includes(member.id));
  };

  return {
    ...board,
    panels: board.panels.map((panel) => {
      const to = panel.attached?.to;
      const next = to && 'panel' in to && ids.includes(to.panel) ? staying(to.panel) : undefined;
      return next ? { ...panel, attached: { ...panel.attached!, to: { panel: next.id } } } : panel;
    })
  };
}

/** `panel` in no stack. */
function alone(panel: Panel): Panel {
  const { stack: _, front: __, ...rest } = panel;
  return rest;
}

function inFront(board: Board, id: string): Board {
  const stack = stackOf(board, board.panels.find((panel) => panel.id === id)!);
  return {
    ...board,
    panels: board.panels.map((panel) => {
      if (!stack.includes(panel) || (panel.id === id) === !!panel.front) {
        return panel;
      }

      const { front: _, ...rest } = panel;
      return panel.id === id ? { ...rest, front: true } : rest;
    })
  };
}

/** Changes panels `ids` and puts them last, over the others, in their order. */
function raise(board: Board, ids: readonly string[], change: (panel: Panel) => Panel): Board {
  const raised = board.panels.filter(({ id }) => ids.includes(id));
  return {
    ...board,
    panels: [...board.panels.filter((panel) => !raised.includes(panel)), ...raised.map(change)]
  };
}

/** A stack of one tab is a panel by itself. */
function settle(board: Board): Board {
  return {
    ...board,
    panels: board.panels.map((panel) => (panel.stack !== undefined && stackOf(board, panel).length === 1 ? alone(panel) : panel))
  };
}
