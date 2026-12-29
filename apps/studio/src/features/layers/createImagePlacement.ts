import { editable } from '@taperpaint/core/input';
import { createNativeDroppable } from '@solid-primitives/drag-drop';
import { createEventListener } from '@solid-primitives/event-listener';
import { isFontFile } from '../fonts';

/**
 * Routes pasted and dropped images to the session's placement command, and dropped fonts to text. Must be created within a Solid owner,
 * which removes the listeners on disposal.
 */
export function createImagePlacement(options: {
  /** Whether a layer can be added now; a paste or drop at another time is left to the browser. */
  canPlace: () => boolean;
  place: (file: File) => void;
  /** Takes dropped files with fonts. */
  addFonts: (files: File[]) => void;
}) {
  createEventListener(window, 'paste', (event: ClipboardEvent) => {
    if (editable(event.target) || (event.target instanceof Element && event.target.closest('dialog[open]'))) {
      return;
    }

    const file = imageFile(event.clipboardData?.files);
    if (file && options.canPlace()) {
      event.preventDefault();
      options.place(file);
    }
  });
  const drop = createNativeDroppable({
    accept: (event) => options.canPlace() && Array.from(event.dataTransfer?.types ?? []).includes('Files'),
    onEnter: (event) => event.preventDefault(),
    onOver: (event) => {
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
    },
    onDrop: (event) => {
      const file = imageFile(event.dataTransfer?.files);
      const fonts = Array.from(event.dataTransfer?.files ?? []).filter(isFontFile);
      if (file) {
        options.place(file);
      } else if (fonts.length) {
        options.addFonts(fonts);
      }
    }
  });

  return {
    /** Attach to the element that accepts dropped image and font files. */
    ref: drop.ref,
    /** A file is being dragged over the drop element. */
    isOver: drop.isOver
  };
}

/** The first image among `files`, if any. */
function imageFile(files: FileList | undefined) {
  return Array.from(files ?? []).find((file) => file.type.startsWith('image/'));
}
