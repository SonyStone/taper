import { documentOperations } from '@taperpaint/core/operations/document';
import type { NoticeFamily } from '../notifications';

type FolderAccessNoticeContext = {
  drawingFolder: { status: () => { name: string; access: string } | undefined };
  dispatch: (id: string, params?: unknown) => unknown;
};

/**
 * Stands while the browser waits for the user to allow the drawing's folder again, as it may after a restart; until
 * then the parts of the drawing kept only there do not show.
 */
export const folderAccessNotices: NoticeFamily<FolderAccessNoticeContext> = {
  now({ drawingFolder, dispatch }) {
    const status = drawingFolder.status();
    return status?.access !== 'prompt' ? undefined : {
      id: 'folder-access', kind: 'state', tone: 'care', icon: 'folder', text: `The drawing is kept in “${status.name}”.`,
      actions: [{ label: 'Allow access', primary: true, run: () => void dispatch(documentOperations.folder.id, { action: 'allow' }) }]
    };
  }
};
