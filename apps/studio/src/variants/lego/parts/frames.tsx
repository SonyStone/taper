import { documentOperations } from '@taperpaint/core/operations/document';
import { FramesSection } from '../../../features/frames';
import { PanelHeader } from '../../../shared/ui/PanelHeader';
import styles from '../LegoStudio.module.css';
import { ActionPart } from './actions';
import { definePart } from './definition';

/**
 * Frames: folders of layers with a rectangle of the drawing, to work in, show, export and link to. A press opens their chooser; the button is on
 * while a frame is active. Adjust puts the frame's handles over the drawing and closes the chooser, which would cover them.
 */
export const framesPart = definePart({
  kind: 'action:frames',
  family: 'action',
  group: 'view',
  section: 'Tools',
  label: 'Frames',
  icon: 'selectRect',
  endsMenu: true,
  needs: (s, f) => ({
    label: 'Frames',
    icon: 'selectRect' as const,
    get span() {
      return f.span;
    },
    get active() {
      return s.document.frames.active() !== undefined;
    },
    get status() {
      return s.document.frames.active()?.name;
    },
    get disabled() {
      return !s.document.ready();
    },
    onPress: (anchor: Element) => f.onPopup(anchor, { kind: 'part', partKind: f.kind })
  }),
  View: ActionPart,
  popup: {
    aside: true,
    needs: (s, f) => {
      const edit = f.command((params: object) => s.operators.dispatch('frame.edit', params, { source: 'part' }));
      return {
        get frames() {
          return s.document.frames.all();
        },
        get active() {
          return s.document.frames.active();
        },
        get disabled() {
          return !s.document.canUpdateFeatures();
        },
        get adjusting() {
          return s.workspace.adjustingFrames().length > 0;
        },
        get chosen() {
          return s.document.frames.chosen();
        },
        onChoose: (ids: readonly string[]) => void s.operators.dispatch('frame.choose', { ids: [...ids] }, { source: 'part' }),
        onArrange: (ids: readonly string[], gap: number) => edit({ action: 'arrange', ids, gap }),
        onClipAll: (ids: readonly string[], clips: boolean) => edit({ action: 'clipAll', ids, clips }),
        onRemoveAll: (ids: readonly string[]) => edit({ action: 'removeAll', ids }),
        onAdjustAll: f.command((ids: readonly string[]) => {
          s.workspace.adjustFrames(ids);
          f.onDone();
          return s.operators.dispatch('frame.goTo', { ids: [...ids] }, { source: 'part' });
        }),
        onActivate: (id: string | undefined) => edit({ action: 'activate', id }),
        onAdd: () => edit({ action: 'add' }),
        onRename: (id: string, name: string) => edit({ action: 'rename', id, name }),
        onRemove: (id: string) => edit({ action: 'remove', id }),
        onClip: (id: string, clips: boolean) => edit({ action: 'clip', id, clips }),
        onAdjust: f.command((adjusting: boolean) => {
          const id = adjusting ? s.document.frames.active()?.id : undefined;
          s.workspace.adjustFrames(id === undefined ? [] : [id]);
          f.onDone();
          // A new frame covers the view, which leaves its handles at the very edge.
          return id && s.operators.dispatch('frame.goTo', { id }, { source: 'part' });
        }),
        onGoTo: f.command((...ids: string[]) => s.operators.dispatch('frame.goTo', { ids }, { source: 'part' })),
        onExport: f.command(
          ({ id, name }: Parameters<Parameters<typeof FramesSection>[0]['onExport']>[0], format: 'png' | 'psd') =>
            s.operators.dispatch(
              documentOperations[format].id,
              { frame: id, name: `${name}.${format}` },
              { source: 'part' }
            )
        ),
        onExportArtboards: f.command((ids: readonly string[]) =>
          s.operators.dispatch(documentOperations.psd.id, { frames: [...ids], name: 'Frames.psd' }, { source: 'part' })
        ),
        onCopyLink: (id: string) =>
          navigator.clipboard.writeText(s.document.frames.linkTo(id)).then(
            () => true,
            () => false
          ),
        onDone: f.onDone
      };
    },
    View: (props) => (
      <div class={styles.featurePopup}>
        <PanelHeader title="Frames" onClose={props.onDone} />
        <div class={styles.featureSection}>
          <FramesSection {...props} />
        </div>
      </div>
    )
  }
});
