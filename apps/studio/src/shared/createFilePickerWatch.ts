import { createEventListener } from '@solid-primitives/event-listener';
import { createTransactionalStore } from './createTransactionalStore';

/**
 * Whether the user is choosing a file for a file input of this page. The chooser may cover the page, which is then
 * hidden although it is in use. It counts from the input's click until its `change` or `cancel`; a browser without
 * `cancel` leaves it true once the user chose nothing. Must be created within a Solid owner.
 */
export function createFilePickerWatch() {
  const picker = createTransactionalStore({ open: false });
  createEventListener(document, 'click', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') {
      return;
    }

    const close = () => {
      input.removeEventListener('change', close);
      input.removeEventListener('cancel', close);
      picker.transact((s) => { s.open = false; });
    };
    picker.transact((s) => { s.open = true; });
    // On the input itself: the panel it is in may be gone from the document by then.
    input.addEventListener('change', close);
    input.addEventListener('cancel', close);
  }, { capture: true });

  return { isOpen: () => picker.read((s) => s.open) };
}
