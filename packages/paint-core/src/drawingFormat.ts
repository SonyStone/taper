import { blendModes, isBasicBlend } from '@taperpaint/gpu/blendModes';
import type { DocumentNode, OpenContents, PsdSource } from './document';
import { blendsWithClipped, clipBases } from './layerTree';
import type { PictureFile, SmartContents } from './smartObject';
import {
  hasArt, hasDashes, hasGradient, hasOwnFinish, hasOwnFont, hasOwnWidths, hasSoftEdges, isMixedText, isSpacedText, isTextOnLine,
  type VectorShape
} from './vectorShapes';

/**
 * The format a drawing is saved in: the oldest that keeps all of it, so an older build opens every drawing it can show in
 * full and refuses the others, rather than open them without what it does not know.
 *
 * Until version 25 each addition took the next number, and a build knows all up to its own. From version 26 on a drawing
 * names what it `needs` instead, so additions made side by side do not compete for a number: see {@link drawingParts}.
 */
export function formatOf(drawing: FormattedDrawing, parts: readonly DrawingPart[] = drawingParts): { version: number; needs?: string[] } {
  const lists = [
    drawing.nodes,
    ...(drawing.opened ?? []).map(({ contents }) => contents.nodes),
    ...[...(drawing.pictures?.values() ?? [])].flatMap(({ contents }) => (contents ? [contents.nodes] : []))
  ];
  const holds = (part: DrawingPart) =>
    !!part.drawing?.(drawing) || lists.some((nodes) => !!part.nodes?.(nodes) || nodes.some((node) =>
      !!part.node?.(node) || (!!part.shape && node.kind !== 'group' && !!node.shapes?.some(part.shape))
    ));
  const needs = parts.filter((part) => typeof part.since === 'string' && holds(part)).map(({ since }) => since as string);
  if (needs.length) {
    return { version: namedVersion, needs };
  }

  const newest = parts.findLast((part) => typeof part.since === 'number' && holds(part));
  return { version: (newest?.since as number | undefined) ?? 4 };
}

/** Throws, in words for the person who opens it, for a drawing in a newer format than this build has. */
export function checkFormat({ version, needs }: { version?: unknown; needs?: unknown }, parts: readonly DrawingPart[] = drawingParts) {
  const known = new Set<unknown>(parts.map(({ since }) => since));
  const unknown = Array.isArray(needs) ? needs.filter((need) => !known.has(need)) : [];
  if (unknown.length) {
    throw new Error(`This drawing has ${unknown.join(' and ')}, which this version of Taper cannot show yet. Update Taper to open it.`);
  }

  if (typeof version === 'number' && version > namedVersion) {
    throw new Error('This drawing was saved by a newer version of Taper. Update Taper to open it.');
  }
}

/** The version of every drawing that names what it `needs`, and the newest there is. */
export const namedVersion = 26;

/** What decides the format of a drawing: the nodes and what `snapshotDocument` saves beside them. */
export type FormattedDrawing = {
  nodes: readonly DocumentNode[];
  psdSource?: PsdSource;
  pictures?: ReadonlyMap<string, PictureFile>;
  opened?: readonly { open: OpenContents; contents: SmartContents }[];
};

/**
 * Something a drawing may have that builds before it do not know. It is looked for wherever it may be: in the drawing,
 * in the contents of its smart objects and in the contents that are open.
 */
export type DrawingPart = {
  /** What it is called, in words that go into "This drawing has …". Up to version 25 parts had numbers instead. */
  since: string | number;
  drawing?: (drawing: FormattedDrawing) => unknown;
  nodes?: (nodes: readonly DocumentNode[]) => unknown;
  node?: (node: DocumentNode) => unknown;
  shape?: (shape: VectorShape) => unknown;
};

/**
 * All that older builds do not know, the oldest first. Add what is new at the end, with a name that is never changed or
 * used again, and read it in `storage`. {@link SavedDocument} describes the versions.
 */
const drawingParts: readonly DrawingPart[] = [
  { since: 5, nodes: (nodes) => [...clipBases(nodes).values()].some((base) => base.kind === 'group') },
  { since: 6, node: (node) => node.mask },
  { since: 7, drawing: ({ psdSource }) => psdSource, nodes: (nodes) => [...clipBases(nodes).values()].some(blendsWithClipped), node: blendsAnew },
  { since: 8, node: (node) => node.kind === 'group' && node.frame },
  { since: 9, node: (node) => node.kind !== 'group' && node.shapes },
  { since: 10, shape: ({ geometry }) => geometry.kind === 'text' },
  { since: 11, shape: hasOwnFont },
  { since: 12, shape: isMixedText },
  { since: 13, shape: isSpacedText },
  { since: 14, shape: hasOwnFinish },
  { since: 15, shape: hasOwnWidths },
  { since: 16, node: (node) => node.kind !== 'group' && node.shapeLook },
  { since: 17, shape: hasGradient },
  { since: 18, node: (node) => node.kind !== 'group' && node.strokes },
  { since: 19, shape: hasDashes },
  { since: 20, drawing: ({ pictures }) => pictures?.size, node: (node) => node.kind !== 'group' && node.smartObject },
  { since: 21, node: (node) => node.kind !== 'group' && node.smartObject?.linked },
  { since: 22, shape: isTextOnLine },
  { since: 23, drawing: ({ opened, pictures }) => opened?.length || [...(pictures?.values() ?? [])].some(({ contents }) => contents) },
  { since: 24, shape: hasArt },
  { since: 25, shape: hasSoftEdges },
  { since: 'a frame with a background', node: (node) => node.kind === 'group' && node.frame?.background }
];

function blendsAnew(node: DocumentNode) {
  return (node.fill ?? 1) < 1 || node.alphaFills || node.effects?.length || node.psd || (node.kind !== 'group' && node.adjustment) ||
    (node.blend !== 'pass-through' && !isBasicBlend(blendModes.indexOf(node.blend)));
}
