import { editable } from '@taperpaint/core/input';
import { createNativeDroppable } from '@solid-primitives/drag-drop';
import { createEventListener } from '@solid-primitives/event-listener';
import { isFontFile } from '../fonts';
import { isDrawing, isPicture } from '../pictures';

/**
 * Routes pasted and dropped images to the session's placement command, Paint and Photoshop files to opening them, and
 * dropped fonts to text. Of several images and drawings it takes the first. Must be created within a Solid owner,
 * which removes the listeners on disposal.
 */
export function createImagePlacement(options: {
  /** Whether a layer can be added now; a paste or drop at another time is left to the browser. */
  canPlace: () => boolean;
  place: (file: File) => void;
  /** Opens a pasted or dropped Paint or Photoshop file. */
  open: (file: File) => void;
  /** Takes dropped files with fonts. */
  addFonts: (files: File[]) => void;
}) {
  createEventListener(window, 'paste', (event: ClipboardEvent) => {
    if (editable(event.target) || (event.target instanceof Element && event.target.closest('dialog[open]'))) {
      return;
    }

    const file = canvasFile(event.clipboardData?.files);
    if (file && options.canPlace()) {
      event.preventDefault();
      take(file);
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
      const file = canvasFile(event.dataTransfer?.files);
      const fonts = Array.from(event.dataTransfer?.files ?? []).filter(isFontFile);
      if (file) {
        take(file);
      } else if (fonts.length) {
        options.addFonts(fonts);
      }
    }
  });

  return {
    /** Attach to the element that accepts dropped image, drawing and font files. */
    ref: drop.ref,
    /** A file is being dragged over the drop element. */
    isOver: drop.isOver
  };

  function take(file: File) {
    (isDrawing(file) ? options.open : options.place)(file);
  }
}

/** The first image or drawing among `files`, if any. */
function canvasFile(files: FileList | undefined) {
  return Array.from(files ?? []).find((file) => isPicture(file) || isDrawing(file));
}
