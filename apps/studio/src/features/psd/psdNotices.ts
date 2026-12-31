import { documentOperations } from '@taperpaint/core/operations/document';
import type { PsdOpened } from '@taperpaint/core/protocol';
import type { Notice, NoticeFamily } from '../notifications';

type PsdNoticeContext = {
  engine: { opening: () => boolean; restored: () => { psdOpened?: PsdOpened } | undefined };
};

/**
 * That the layers of a Photoshop document are still being read, and once they are, what the drawing does not have of
 * it. A document that opened whole says so only if it took long enough to show that it was being read.
 */
export const psdNotices: NoticeFamily<PsdNoticeContext> = {
  now({ engine }) {
    const about = documentOperations.import.id;
    const notices: Notice[] = [];
    if (engine.opening()) {
      notices.push({ id: 'psd-opening', kind: 'state', icon: 'layers', text: 'Loading the layers…', about });
    }

    const opened = engine.restored()?.psdOpened;
    if (opened) {
      const missing = openedMessage(opened);
      notices.push({
        id: 'psd-opened', kind: 'brief', concludes: 'psd-opening', occasion: opened, about,
        ...(missing ? { title: 'Photoshop document', text: missing, tone: 'care' } : { text: 'All layers are loaded.', quiet: true })
      });
    }

    return notices;
  }
};

/** What to tell about `opened`, or undefined when the document opened whole. */
export function openedMessage({ depth, mode, notShown, flattened }: PsdOpened): string | undefined {
  const parts: string[] = [];
  if (depth || mode) {
    parts.push(`Converted from ${[depth && `${depth}-bit`, mode].filter(Boolean).join(' ')} to 8-bit RGB.`);
  }

  if (flattened) {
    parts.push(`${count(flattened, 'special layer')}, such as text, adjustments or effects, became plain pixels.`);
  }

  if (notShown) {
    parts.push(
      `${count(notShown, 'layer')} ${notShown === 1 ? 'has' : 'have'} effects or settings the canvas does not show yet. A saved PSD keeps them.`
    );
  }

  return parts.length ? parts.join(' ') : undefined;
}

function count(amount: number, name: string) {
  return `${amount} ${name}${amount === 1 ? '' : 's'}`;
}
