import { z } from 'zod';
import type { Gallery } from '../gallery';
import { defineDocumentOperator, type AnyOperator } from '../../shared/operators/defineOperator';

/** Dependencies of the gallery commands; a host with one drawing, such as the catalogue, has no gallery. */
export type GalleryOperatorContext = { gallery?: Gallery };

/**
 * Defines the commands on the device's drawings. Those that put another drawing under the engine replace the one that is
 * open, so they wait for a transform to be applied, as opening a file does.
 */
export function createGalleryOperators(): readonly AnyOperator<GalleryOperatorContext>[] {
  const operator = defineDocumentOperator<GalleryOperatorContext>();
  const shared = { scope: 'session', category: 'gallery', when: (s: GalleryOperatorContext) => s.gallery !== undefined } as const;
  const id = z.string().min(1);

  return [
    operator({
      ...shared,
      id: 'gallery.new',
      label: 'New drawing',
      description: 'Opens a new empty drawing. The open one stays in the gallery.',
      modal: 'replace',
      run: (s) => s.gallery!.create()
    }),
    operator({
      ...shared,
      id: 'gallery.openDrawing',
      label: 'Open drawing from the gallery',
      description: 'Opens another drawing of this device in place of the open one, which is saved.',
      modal: 'replace',
      params: z.object({ id }),
      run: (s, params) => s.gallery!.open(params.id)
    }),
    operator({
      ...shared,
      id: 'gallery.rename',
      label: 'Rename drawing',
      description: 'Names a drawing of the gallery; a blank name takes the name away.',
      modal: 'safe',
      params: z.object({ id, name: z.string() }),
      run: (s, params) => s.gallery!.rename(params.id, params.name)
    }),
    operator({
      ...shared,
      id: 'gallery.duplicate',
      label: 'Duplicate drawing',
      description: 'Adds a copy of a drawing to the gallery.',
      modal: 'safe',
      params: z.object({ id }),
      run: (s, params) => s.gallery!.duplicate(params.id)
    }),
    operator({
      ...shared,
      id: 'gallery.delete',
      label: 'Delete drawing',
      description: 'Deletes a drawing from this device for good.',
      modal: 'replace',
      params: z.object({ id }),
      run: (s, params) => s.gallery!.remove(params.id)
    })
  ];
}
