import { documentOperations } from '@taperpaint/core/operations/document';
import type { NoticeFamily } from '../notifications';

/** How many layers a pinch or the Group button took into one folder, which a narrow list hardly shows. */
export const layerNotices: NoticeFamily<unknown> = {
  after({ id, params, outcome }) {
    const action = params as { type?: string; ids?: readonly string[] } | undefined;
    const count = action?.type === 'group' ? action.ids?.length ?? 0 : 0;
    return id === documentOperations.layer.id && outcome.status === 'committed' && count > 1
      ? { id: 'layers-grouped', kind: 'brief', icon: 'folder', text: `Grouped ${count} layers` } : undefined;
  }
};
