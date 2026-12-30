import type { Point, ViewSize } from '@taperpaint/core/camera';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { moveShapeBy } from '@taperpaint/core/vectorShapes';
import type { VectorCommand } from '../shapes';
import type { Text, TextContent } from './createText';

/** Text files as text of the drawing: each becomes a layer that the text tool can go on with. */
export function createTextFiles(options: {
  text: Pick<Text, 'column'>;
  /** The middle of the view and how much of it a text may take, in the drawing. */
  view: () => { center: Point; fit: ViewSize };
  run: (command: VectorCommand, requestId: string) => Promise<OperationSettlement>;
}) {
  return {
    /**
     * Writes `file` in the look of the next text on a layer of its own, in the middle of the view, or from its top down
     * where it is taller. Markdown shows as it is meant. Throws for a file without text or in an unknown encoding.
     */
    async place(file: File, requestId: string): Promise<OperationSettlement> {
      const text = untabbed(decoded(new Uint8Array(await file.arrayBuffer())));
      const content: TextContent = isMarkdown(file) ? (await import('./readMarkdown')).readMarkdown(text) : { text: text.trimEnd() };
      if (!content.text.trim()) {
        throw new Error('This file has no text.');
      }

      const { center, fit } = options.view();
      const column = await options.text.column(content, fit.width);
      if (!column) {
        return { status: 'refused', code: 'failed', reason: 'The font for this text is not on this device. Choose another one with the Text tool.' };
      }

      const left = Math.round(center.x - column.width / 2);
      const top = Math.round(center.y - Math.min(column.height, fit.height) / 2);
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Text';
      return options.run({ action: 'add-layer', name, shapes: column.shapes.map((shape) => moveShapeBy(shape, left, top)) }, requestId);
    }
  };
}

export type TextFiles = ReturnType<typeof createTextFiles>;

/** Whether `file` is plain text or Markdown. */
export function isTextFile(file: File) {
  return file.type === 'text/plain' || /\.txt$/i.test(file.name) || isMarkdown(file);
}

function isMarkdown(file: File) {
  return file.type === 'text/markdown' || /\.(?:md|markdown)$/i.test(file.name);
}

/** The text of `bytes`: UTF-16 where they start with its mark, and UTF-8 otherwise. Lines end with `\n`. */
function decoded(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  } catch (cause) {
    throw new Error('This text is neither UTF-8 nor UTF-16. Save it as UTF-8 and bring it again.', { cause });
  }
}

/** `text` with spaces up to the next of the stops, four apart, that its tabs go to: fonts have no letter for a tab. */
function untabbed(text: string): string {
  return text.replace(/^.*\t.*$/gm, (line) => {
    const [first = '', ...parts] = line.split('\t');
    return parts.reduce((before, part) => before.padEnd(before.length + 4 - (before.length % 4)) + part, first);
  });
}
