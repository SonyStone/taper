import { documentOperations } from '@taperpaint/core/operations/document';
import type { NoticeFamily } from '../notifications';

type ContentsNoticeContext = {
  engine: {
    state: () => { contents?: { name: string; inPlace: boolean } };
    switchingContents: () => 'opening' | 'closing' | undefined;
    /** Whether the drawing around the contents is dimmed. */
    shadesAround: () => boolean;
  };
  dispatch: (id: string, params?: unknown) => unknown;
};

/**
 * Stands as long as the contents of a smart object are open: what is worked on, the way back, and for contents that lie
 * in the drawing around them how that shows. Those that are stretched or in perspective are open upright, by themselves.
 */
export const contentsNotices: NoticeFamily<ContentsNoticeContext> = {
  now({ engine, dispatch }) {
    const { contents } = engine.state();
    const switching = engine.switchingContents();
    const card = { id: 'contents', kind: 'state', icon: 'picture', about: documentOperations.openContents.id } as const;
    if (switching === 'opening') {
      return { ...card, text: 'Opening the contents of the smart object…' };
    }

    if (!contents) {
      return undefined;
    }

    if (switching === 'closing') {
      return { ...card, text: 'Putting the contents back into the drawing…' };
    }

    const shaded = engine.shadesAround();
    return {
      ...card,
      text: `Contents of “${contents.name}”`,
      actions: [
        ...(contents.inPlace ? [{
          label: 'Dim the drawing around',
          title: shaded ? 'Show the drawing around as it is' : 'Dim the drawing around',
          icon: 'shade' as const,
          pressed: shaded,
          run: () => void dispatch(documentOperations.shadeAround.id, { on: !shaded })
        }] : []),
        {
          label: 'Back',
          title: 'Back to the drawing, where every copy of the object then looks like this',
          primary: true,
          run: () => void dispatch(documentOperations.closeContents.id)
        }
      ]
    };
  },
  after: ({ id, outcome }, { engine }) =>
    id === documentOperations.closeContents.id && outcome.status === 'committed' && !engine.state().contents
      ? { id: 'contents-closed', kind: 'brief', concludes: 'contents', quiet: true, text: 'Back in the drawing' }
      : undefined
};
