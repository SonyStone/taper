import { editable } from '@taperpaint/core/input';
import { createNativeDroppable } from '@solid-primitives/drag-drop';
import { createEventListener } from '@solid-primitives/event-listener';
import { isBrushFile } from '../brush-library';
import { isFontFile } from '../fonts';
import { isDrawing, isPicture } from '../pictures';
import { isSvgFile } from '../svg';
import { isTextFile } from '../text';

/** What a file is to the editor, in the order files of one drop are taken: a drawing takes the place of the open one last. */
const kinds = [
  ['brushes', isBrushFile],
  ['fonts', isFontFile],
  ['pictures', (file) => isPicture(file) || isSvgFile(file)],
  ['texts', isTextFile],
  ['drawings', isDrawing]
] as const satisfies readonly (readonly [string, (file: File) => boolean])[];

/** Takes the files of one kind from a drop, in the order they were dropped. */
export type TakeFiles = Record<(typeof kinds)[number][0], (files: File[]) => Promise<unknown> | void>;

/**
 * Brings pasted and dropped files to what takes their kind, one kind after another. Text dragged from another page or
 * app is taken as a text file; pasted text is left to the browser. Must be created within a Solid owner, which removes
 * the listeners on disposal.
 */
export function createDroppedFiles(options: {
  /** Whether the drawing can be changed now; a paste or drop at another time is left to the browser. */
  canTake: () => boolean;
  take: TakeFiles;
  /** Receives the files of a drop that nothing here can use. */
  onUnknown: (files: File[]) => void;
}) {
  createEventListener(window, 'paste', (event: ClipboardEvent) => {
    if (editable(event.target) || (event.target instanceof Element && event.target.closest('dialog[open]'))) {
      return;
    }

    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.some(kindOf) && options.canTake()) {
      event.preventDefault();
      void take(files);
    }
  });
  const drop = createNativeDroppable({
    accept: (event) => options.canTake() && (carries(event, 'Files') || carriesText(event)),
    onEnter: (event) => event.preventDefault(),
    onOver: (event) => {
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
    },
    onDrop: (event) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length) {
        void take(files);
      } else if (carriesText(event)) {
        void take([new File([event.dataTransfer!.getData('text/plain')], 'Text.txt', { type: 'text/plain' })]);
      }
    }
  });

  return {
    /** Attach to the element that accepts dropped files. */
    ref: drop.ref,
    /** Something that can be taken is being dragged over the drop element. */
    isOver: drop.isOver
  };

  async function take(files: File[]) {
    for (const [kind] of kinds) {
      const own = files.filter((file) => kindOf(file) === kind);
      if (own.length) {
        await options.take[kind](own);
      }
    }

    // Last, as opening a drawing clears what was said before.
    const unknown = files.filter((file) => !kindOf(file));
    if (unknown.length) {
      options.onUnknown(unknown);
    }
  }
}

function kindOf(file: File) {
  return kinds.find(([, is]) => is(file))?.[0];
}

function carries({ dataTransfer }: DragEvent, type: string) {
  return !!dataTransfer?.types.includes(type);
}

/** Whether text is dragged that is no link or picture of a page, which come with their address as text. */
function carriesText(event: DragEvent) {
  return carries(event, 'text/plain') && !carries(event, 'text/uri-list');
}
