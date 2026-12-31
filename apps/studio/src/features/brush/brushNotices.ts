import type { Notice } from '../notifications';

/** That brush `name` is deleted, with the way back for as long as it shows; then `finish` makes it final. */
export function brushDeletedNotice(id: string, name: string, { undo, finish }: { undo: () => void; finish: () => void }): Notice {
  return {
    id: `brush-deleted ${id}`, kind: 'brief', tone: 'plain', icon: 'trash', text: `${name} deleted`,
    actions: [{ label: 'Undo', run: undo }], onDismiss: finish
  };
}
