import { documentOperations, type OperationSettlement } from '@taperpaint/core/operations/document';
import { z } from 'zod';
import type { DrawingFolderControl } from '../drawing-folder';
import type { Frame } from '../frames';
import type { Gallery } from '../gallery';
import type { Pictures } from '../pictures';
import { isSvgFile, type SvgFiles } from '../svg';
import type { TextFiles } from '../text';
import { defineDocumentOperator, defineLocalOperator, type OperationHost, type AnyOperator } from '../../shared/operators/defineOperator';

/** Dependencies of the file commands, shared by editor and catalogue hosts. */
export type FileOperatorContext = OperationHost & {
  drawingFolder: Pick<DrawingFolderControl, 'supported' | 'save' | 'open' | 'unlink' | 'allow'>;
  placeImage: (file: File, requestId: string) => Promise<OperationSettlement>;
  /** The frame in front, which the picture commands take in place of the view, and opening a picture. */
  pictures: Pick<Pictures, 'open' | 'close' | 'opened' | 'exported' | 'copy' | 'share' | 'canShare'>;
  svg: Pick<SvgFiles, 'place' | 'canExport' | 'export'>;
  textFiles: Pick<TextFiles, 'place'>;
  frames: { activeFrame: () => Frame | undefined };
  /** Where a drawing from outside goes, and the open drawing's name; without one it replaces the open drawing. */
  gallery?: Pick<Gallery, 'arrive' | 'name'>;
  /** Connection controls exist only when the operator registry belongs to an open drawing. */
  drawingConnection?: {
    canSwitchWorker: () => boolean;
    setWorkerEnabled: (enabled: boolean) => boolean;
    retry: () => boolean;
    canTakeOver: () => boolean;
    takeOver: () => void;
  };
};

/** Defines the file commands in registry order. */
export function createFileOperators(): readonly AnyOperator<FileOperatorContext>[] {
  const localOperator = defineLocalOperator<FileOperatorContext>();
  const documentOperator = defineDocumentOperator<FileOperatorContext>();

  return [
    // File
    documentOperator({
      ...documentOperations.import,
      description: 'Opens a Paint or PSD file or a serialized Paint drawing as a new drawing of the gallery.',
      params: z.union([
        z.object({
          file: z.instanceof(Blob).describe('Drawing file supplied by the host'),
          /** Loads the file into the open drawing, whose content is lost, as a debug tool restores a state. */
          replace: z.literal(true).optional()
        }),
        z.object({ text: z.string() })
      ]),
      run(s, params, requestId) {
        const source = 'file' in params ? { file: params.file } : params;
        const load = () => s.operate({ id: documentOperations.import.id, params: source }, requestId);
        return s.gallery && !('replace' in params)
          ? s.gallery.arrive('file' in params ? fileTitle(params.file) : undefined, load)
          : load();
      }
    }),
    documentOperator({
      ...documentOperations.download,
      run(s, params, requestId) {
        const name = namedFile(s, 'paint');
        return s.operate({ id: documentOperations.download.id, params: params ?? (name ? { name } : undefined) }, requestId);
      }
    }),
    documentOperator({
      ...documentOperations.png,
      run: (s, params, requestId) =>
        s.operate({ id: documentOperations.png.id, params: params ?? s.pictures.exported() }, requestId)
    }),
    localOperator({
      id: 'file.copyPicture',
      modal: 'safe',
      label: 'Copy picture',
      category: 'file',
      description: 'Copies the framed picture, or else the visible canvas, to the system clipboard as a PNG image.',
      when: (s) => s.pictures.copy !== undefined,
      run: (s) => s.pictures.copy?.()
    }),
    localOperator({
      id: 'file.sharePicture',
      modal: 'safe',
      label: 'Share picture',
      category: 'file',
      description: 'Hands the framed picture, or else the visible canvas, to another app through the share sheet.',
      when: (s) => s.pictures.canShare(),
      run: (s) => s.pictures.share()
    }),
    localOperator({
      id: 'file.closePicture',
      modal: 'safe',
      label: 'Close picture',
      category: 'file',
      description: 'Stops framing the opened picture; its pixels and the notes over it stay.',
      when: (s) => s.pictures.opened() !== undefined,
      run: (s) => s.pictures.close()
    }),
    documentOperator({
      ...documentOperations.psd,
      description: 'Exports the layers of the frame worked in, unless it is an artboard, or else of the whole drawing, as a PSD file.',
      run(s, params, requestId) {
        const frame = s.frames.activeFrame();
        const name = namedFile(s, 'psd');
        // The artboards of an opened document are saved together.
        const active = frame && !frame.artboard ? { frame: frame.id, name: `${frame.name}.psd` } : name ? { name } : undefined;
        return s.operate({ id: documentOperations.psd.id, params: params ?? active }, requestId);
      }
    }),
    localOperator({
      id: 'file.exportSvg',
      label: 'Export shapes',
      category: 'file',
      description: 'Exports the shapes that show, of the frame worked in or else of the whole drawing, as an SVG file.',
      when: (s) => s.svg.canExport(),
      run: async (s) => { await s.svg.export(s.gallery?.name()?.replace(/[\\/:*?"<>|]/g, '-')); }
    }),
    documentOperator({
      ...documentOperations.folder,
      params: z.object({ action: z.enum(['save', 'open', 'unlink', 'allow']) }),
      when: (s, params) => !params || (params.action !== 'save' && params.action !== 'open') || s.drawingFolder.supported,
      run: async (s, { action }, requestId) => {
        let outcome: Promise<OperationSettlement> | undefined;
        await s.drawingFolder[action]((params) => {
          const run = () => s.operate({ id: documentOperations.folder.id, params }, requestId);
          outcome = s.gallery && params.action === 'open' ? s.gallery.arrive(params.directory.name, run) : run();
        });
        return outcome ?? { status: 'noop', reason: 'The drawing folder did not change.' };
      }
    }),
    documentOperator({
      id: 'file.placeImage',
      hostOnly: true,
      scope: 'document',
      modal: 'edit',
      label: 'Place image',
      category: 'file',
      description: 'Places an image file as a new layer centered in the current view; an SVG becomes a layer of shapes.',
      params: z.object({ file: z.instanceof(File) }),
      run: (s, { file }, requestId) => (isSvgFile(file) ? s.svg.place(file, requestId) : s.placeImage(file, requestId))
    }),
    documentOperator({
      id: 'file.placeText',
      hostOnly: true,
      scope: 'document',
      modal: 'edit',
      label: 'Place text',
      category: 'file',
      description: 'Writes a plain text or Markdown file on a layer of its own, centered in the current view.',
      params: z.object({ file: z.instanceof(File) }),
      run: (s, { file }, requestId) => s.textFiles.place(file, requestId)
    }),

    documentOperator({
      id: 'file.openPicture',
      hostOnly: true,
      scope: 'document',
      modal: 'edit',
      label: 'Open picture',
      category: 'file',
      description: 'Lays an image at its own size on free canvas, framed, with an empty layer above it to draw notes on; an SVG becomes a layer of shapes.',
      params: z.object({ file: z.instanceof(File) }),
      run: (s, { file }, requestId) => (isSvgFile(file) ? s.svg.place(file, requestId) : s.pictures.open(file, requestId))
    }),

    // Drawing connection. Each replaces the engine, whose disposal rolls back an open transform preview, so the modal
    // policy refuses them mid-transform (master let them start and left the box without its pixels).
    localOperator({
      id: 'document.setWorkerEnabled',
      label: 'Set drawing worker mode',
      modal: 'edit',
      description: 'Switches a ready drawing after a checkpoint, or restarts an unavailable engine in the selected mode.',
      params: z.object({ enabled: z.boolean() }),
      when: (s) => s.drawingConnection?.canSwitchWorker() ?? false,
      run: (s, { enabled }) => s.drawingConnection!.setWorkerEnabled(enabled)
    }),
    localOperator({
      id: 'document.retryDrawing',
      label: 'Retry opening the drawing',
      modal: 'edit',
      description: 'Restarts an unavailable drawing engine in its current mode.',
      when: (s) => s.drawingConnection !== undefined,
      run: (s) => s.drawingConnection!.retry()
    }),
    localOperator({
      id: 'document.takeOverDrawing',
      label: 'Take over drawing storage',
      modal: 'replace',
      description: 'Reopens a drawing whose storage lock was held by another tab.',
      when: (s) => s.drawingConnection?.canTakeOver() ?? false,
      run: (s) => s.drawingConnection!.takeOver()
    })
  ];
}

/** A file's name without its extension; none for a blob. */
function fileTitle(file: Blob) {
  return file instanceof File ? file.name.replace(/\.[^.]+$/, '') : undefined;
}

/** A file name after the open drawing's name, or undefined for a drawing without one. */
function namedFile(s: Pick<FileOperatorContext, 'gallery'>, extension: string) {
  const name = s.gallery?.name()?.replace(/[\\/:*?"<>|]/g, '-');
  return name && `${name}.${extension}`;
}
