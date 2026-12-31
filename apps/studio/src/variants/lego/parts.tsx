import { replacedSettings } from '../../features/brush-editor';
import { findPart, type Board, type Panel, type Part, type Span, type Stretch } from './board';
import type { Room } from './grid';
import type { LegoServices } from './LegoServices';
import { resolveLook } from './looks';
import { actionParts } from './parts/actions';
import { brushSettingKind } from './parts/brushChannels';
import { colorParts } from './parts/colors';
import type { PartDefinition } from './parts/definition';
import { adjustPart } from './parts/adjust';
import { colorHerePart } from './parts/colorHere';
import { layerHerePart } from './parts/layerHere';
import { layerQuickParts } from './parts/layerQuick';
import { framesPart } from './parts/frames';
import { layerParts } from './parts/layers';
import { gridSizePart, uiBrightnessPart } from './parts/options';
import { presetPart, recentBrushParts } from './parts/presets';
import { sectionPart } from './parts/section';
import { penMenuPart } from './parts/penMenuButton';
import { penPressureKind, pressureCurvePart } from './parts/pressureCurve';
import { sizeGridPart } from './parts/sizeGrid';
import { brushValueParts, valueParts } from './parts/values';
import { workspacePart } from './parts/workspace';

/**
 * The box catalogue. Studio-only schema definitions resolve separately; all bindings remain inert until mounted. The
 * pen's pressure curve follows Pressure calibration, the action that opens the same curve's window, and the Workspace
 * switch follows Options, the menu that also lists the workspaces; the Pen menu button follows Zen, which starts with it.
 */
export const partDefinitions: readonly PartDefinition[] = [
  ...actionParts.flatMap((part): PartDefinition[] =>
    part.kind === 'action:pressure'
      ? [part, pressureCurvePart]
      : part.kind === 'action:options'
        ? [part, workspacePart]
        : part.kind === 'action:rotation'
          ? [part, framesPart]
          : part.kind === 'action:zen'
            ? [part, penMenuPart]
            : [part]
  ),
  ...colorParts,
  ...valueParts,
  sizeGridPart,
  ...layerParts,
  layerHerePart,
  adjustPart,
  colorHerePart,
  ...layerQuickParts,
  presetPart,
  ...recentBrushParts
];

/**
 * Exact lookups reject inherited property names; only preset IDs use an open suffix. A kind the brush studio no longer
 * offers resolves to the part that replaced it (see {@link replacedKinds}), so stored boards keep working.
 */
export function partDefinition(kind: string): PartDefinition | undefined {
  const current = currentKind(kind);

  return definitions.get(current) ?? (current.startsWith('preset:') && current.length > 'preset:'.length ? presetPart : undefined);
}

/**
 * Parts outside the box: a part per brush number setting, which enter the board from the studio, the Options sheet's
 * interface sliders (grid size and UI brightness), and the tile that panels dropped on a column lie in.
 */
export const outsideParts: readonly PartDefinition[] = [...brushValueParts, gridSizePart, uiBrightnessPart, sectionPart];

const definitions: ReadonlyMap<string, PartDefinition> = new Map([...outsideParts, ...partDefinitions].map((definition) => [definition.kind, definition]));

/**
 * Kinds of parts the brush studio once offered, by the kind that replaced them. The stabilizer's level and Leonardo's
 * stabilization became the one Smoothing level; a stored part keeps its kind and shows Smoothing. The brush's
 * three-handle pressure curve became the pen's own curve (2026-11-19). A Photoshop preset's own Size, Spacing,
 * Hardness, Opacity and Flow became the rows every brush shares, in the same units (`replacedSettings`): its Size
 * and Opacity are the board's Size and Opacity.
 */
export const replacedKinds: Readonly<Record<string, string>> = {
  'value:brush:stabilizer-level': 'value:brush:smoothing',
  'value:brush:stabilization': 'value:brush:smoothing',
  'value:brush:pressure-curve': penPressureKind,
  ...Object.fromEntries(
    Object.entries(replacedSettings).map(([old, current]) => [`value:brush:${old}`, brushSettingKind(current)])
  )
};

/** The kind a stored part's `kind` is now: the one that replaced it, or itself. */
export function currentKind(kind: string) {
  return Object.hasOwn(replacedKinds, kind) ? replacedKinds[kind]! : kind;
}

/** Box order and kind lists come from the definitions, preserving stored identifiers. */
export const boxSections = ['Tools', 'Color', 'Values', 'Layers'].map((title) => ({
  id: title,
  title,
  kinds: partDefinitions
    .filter((definition) => definition.section === title && !definition.studioOnly)
    .map((definition) => definition.kind)
}));

/** Resolves the look of `part`, which has `room` (see `Grid.room`), using the shared look resolver. */
export function lookOf(part: Pick<Part, 'kind' | 'span' | 'looks'>, room: Room) {
  const options = partLooks(part.kind);
  return options && resolveLook(part.looks, part.span, options.looks, options.auto(room), room);
}

/** The group a kind's part fuses with (see `PartGroup`), `undefined` for a kind no definition knows. */
export function partGroup(kind: string) {
  return partDefinition(kind)?.group;
}

/** Available looks and their automatic size choice, absent for parts with a single presentation. */
export function partLooks(kind: string) {
  return partDefinition(kind)?.looks;
}

/** How `part` stretches at a wall, in a section and with its floating panel. */
export function partStretch(part: Pick<Part, 'kind' | 'span' | 'fills'>): Stretch {
  return {
    columns: partGrows(part, 'columns'),
    rows: partGrows(part, 'rows'),
    fills: part.fills === true || partDefinition(part.kind)?.stretch === 'rows',
    mostRows: partDefinition(part.kind)?.mostRows?.(part.span.columns)
  };
}

/** Whether `part` stretches along `axis` with its floating panel; see `resizeParts`. */
export function partGrows({ kind, span }: Pick<Part, 'kind' | 'span'>, axis: keyof Span) {
  const grows = partDefinition(kind)?.grows;
  return grows === 'both' || (grows === 'length' && span[axis] > span[axis === 'columns' ? 'rows' : 'columns']);
}

/** The default cell span a new part of `kind` shows at in the catalog and lands with on the board. */
export function partDefaultSpan(kind: string): Span {
  if (kind === 'floating') {
    return floatingPlateSpan;
  }

  return partDefinition(kind)?.defaultSpan ?? singleCellSpan;
}

const singleCellSpan: Span = { columns: 1, rows: 1 };
const floatingPlateSpan: Span = { columns: 3, rows: 1 };

/** Names a kind from its definition or the library's preset name. Unknown identifiers remain readable. */
export function kindLabel(kind: string, presets: ReturnType<LegoServices['presets']['all']>) {
  const definition = partDefinition(kind);
  return definition?.family === 'preset'
    ? (presets.find((preset) => preset.id === kind.slice('preset:'.length))?.name ?? 'Brush')
    : (definition?.label ?? kind);
}

/**
 * What the header of `panel` of `board` says: its own name, its button's for a folder, or what is in it, which is its one
 * part, or the section of the box that most of them are from.
 */
export function panelTitle(board: Board, panel: Panel, presets: ReturnType<LegoServices['presets']['all']>) {
  if (panel.title !== undefined) {
    return panel.title;
  }

  const opener = panel.owner === undefined ? undefined : findPart(board, panel.owner)?.part.kind;

  if (opener !== undefined) {
    return partDefinition(opener)?.owned?.title ?? kindLabel(opener, presets);
  }

  const [first, ...others] = panel.parts.map(({ kind }) => kind);

  if (first === undefined) {
    return 'Panel';
  }

  const sections = [first, ...others].flatMap((kind) => partDefinition(kind)?.section ?? []);
  const count = (section: string) => sections.filter((other) => other === section).length;
  const most = [...new Set(sections)].sort((a, b) => count(b) - count(a))[0];
  return others.length > 0 && most ? most : (partDefinition(first)?.title ?? kindLabel(first, presets));
}
