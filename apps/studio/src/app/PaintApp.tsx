import { registerSW } from 'virtual:pwa-register';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createMemo, createSignal, Errored, latest, Loading, onSettled, Show } from 'solid-js';
import { openGallery } from '../features/gallery';
import { liveRelayUrl, LiveViewer, watchedRoom } from '../features/live';
import { createNotifications, NotificationLayer, sentence, type Notifications } from '../features/notifications';
import { createPwa, PwaControls, updatedNotice } from '../features/pwa';
import type { ReloadGuard } from '../features/session';
import { LegoStudio } from '../variants/lego/LegoStudio';
import styles from './PaintApp.module.css';

/**
 * The editor on the drawing this device had open last, with its gallery, the standalone app's service worker and its
 * File menu controls; or for `?watch=` a live drawing. What the editor tells the user is kept here, above it, so that
 * there is still a way to say that the editor itself failed.
 */
export function PaintApp() {
  /** The open drawing; without one, as while watching a live drawing, a reload loses nothing. */
  const [drawing, setDrawing] = createSignal<ReloadGuard>();
  const pwa = createPwa(registerSW, {
    holding: () => drawing()?.holding() ?? false,
    handOver: async () => latest(drawing)?.handOver()
  });
  const room = watchedRoom(location);
  if (room) {
    return <LiveViewer room={room} url={liveRelayUrl(location, import.meta.env.DEV)} />;
  }

  const notifications = createNotifications();
  onSettled(() => {
    if (pwa.updated) {
      notifications.show(updatedNotice);
    }
  });
  const gallery = createMemo(() => openGallery());
  return (
    <Errored fallback={(error, retry) => <EditorFailed cause={error()} notifications={notifications} onRetry={retry} />}>
      <Loading>
        <Show when={gallery()}>
          {(opened) => (
            <LegoStudio
              gallery={opened()}
              notifications={notifications}
              onDrawing={setDrawing}
              applicationControls={
                <PwaControls pwa={pwa} classes={{ panelNote: styles.panelNote!, buildInfo: styles.buildInfo! }} />
              }
            />
          )}
        </Show>
      </Loading>
    </Errored>
  );
}

/** In place of an editor that could not start or go on: why, and the ways out. */
function EditorFailed(props: { cause: unknown; notifications: Notifications; onRetry: () => void }) {
  onSettled(() => {
    console.error('The editor failed', props.cause);
  });
  props.notifications.follow(() => ({
    id: 'editor-failed', kind: 'decision', tone: 'bad', title: 'Taper could not start',
    text: `${sentence(errorMessage(props.cause))} The drawing stays as it was last saved.`,
    actions: [
      { label: 'Try again', run: () => props.onRetry() },
      { label: 'Reload', primary: true, run: () => location.reload() }
    ]
  }));

  return (
    <div class={styles.failed}>
      <NotificationLayer notifications={props.notifications} />
    </div>
  );
}
