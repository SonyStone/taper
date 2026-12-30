import type { PaintPage } from './fixtures';

/** Drops files on the canvas as from a folder of the computer, each with the `type` the system knows for it, if any. */
export async function dropFiles({ page }: Pick<PaintPage, 'page'>, files: { name: string; bytes: Uint8Array; type?: string }[]) {
  await page.evaluate((files) => {
    const data = new DataTransfer();
    for (const { name, type, text } of files) {
      data.items.add(new File([Uint8Array.from(atob(text), (char) => char.charCodeAt(0))], name, { type }));
    }

    const canvas = document.elementFromPoint(600, 300)!;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      canvas.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, clientX: 600, clientY: 300 }));
    }
  }, files.map(({ name, bytes, type = '' }) => ({ name, type, text: Buffer.from(bytes).toString('base64') })));
}
