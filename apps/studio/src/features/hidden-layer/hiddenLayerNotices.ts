import { documentOperations } from '@taperpaint/core/operations/document';
import type { NoticeAction, NoticeFamily } from '../notifications';
import type { createHiddenLayerGuard } from './createHiddenLayerGuard';

type HiddenLayerNoticeContext = {
  hiddenLayer: { notice: () => ReturnType<ReturnType<typeof createHiddenLayerGuard>['notice']>; dismiss: () => void };
  dispatch: (id: string, params?: unknown) => unknown;
};

/** Why the active layer could not be painted on, with the way to change that. */
export const hiddenLayerNotices: NoticeFamily<HiddenLayerNoticeContext> = {
  now({ hiddenLayer, dispatch }) {
    const refused = hiddenLayer.notice();
    if (!refused) {
      return undefined;
    }

    const { id, name, hiddenFolder } = refused;
    const show = (label: string, target: string): NoticeAction => ({
      label, primary: true, run: () => void dispatch(documentOperations.layer.id, { type: 'update', id: target, patch: { visible: true } })
    });
    const rasterize: NoticeAction = { label: 'Turn into pixels', run: () => void dispatch('layer.rasterize', { id }) };
    const say = (text: string, icon: 'layers' | 'sliders' | 'shapes' | 'picture' | 'strokes' | 'hidden', ...actions: NoticeAction[]) =>
      ({ id: 'hidden-layer', kind: 'hint', text, icon, actions, occasion: refused.contact, onDismiss: hiddenLayer.dismiss }) as const;

    if (refused.folder) {
      return say(`“${name}” is a folder: select a layer in it to paint.`, 'layers');
    }

    if (refused.adjustment) {
      return say(`“${name}” is an adjustment: paint on its mask, or select a layer with pixels.`, 'sliders');
    }

    if (refused.shapes) {
      return say(`“${name}” holds shapes. Turn them into pixels to paint here, or use another layer.`, 'shapes', { ...rasterize, primary: true });
    }

    if (refused.smartObject) {
      return say(
        `“${name}” is a smart object. Paint on its contents, or turn it into pixels.`, 'picture', rasterize,
        { label: 'Edit contents', primary: true, run: () => void dispatch(documentOperations.openContents.id, { id }) }
      );
    }

    if (refused.strokes) {
      return say(
        `“${name}” holds strokes, which only brushes paint. Turn them into pixels to fill here, or use another layer.`, 'strokes',
        { ...rasterize, primary: true }
      );
    }

    return hiddenFolder
      ? say(`“${name}” is in the hidden folder “${hiddenFolder.name}”, so it cannot be painted on.`, 'hidden', show('Show folder', hiddenFolder.id))
      : say(`“${name}” is hidden, so it cannot be painted on.`, 'hidden', show('Show layer', id));
  }
};
