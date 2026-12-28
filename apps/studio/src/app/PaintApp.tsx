import { registerSW } from 'virtual:pwa-register';
import { createMemo, Loading, Show } from 'solid-js';
import { openGallery } from '../features/gallery';
import { liveRelayUrl, LiveViewer, watchedRoom } from '../features/live';
import { createPwa, PwaControls } from '../features/pwa';
import { LegoStudio } from '../variants/lego/LegoStudio';
import styles from './PaintApp.module.css';

/**
 * The editor on the drawing this device had open last, with its gallery, the standalone app's service worker and its
 * File menu controls; or for `?watch=` a live drawing.
 */
export function PaintApp() {
  const pwa = createPwa(registerSW);
  const room = watchedRoom(location);
  if (room) {
    return <LiveViewer room={room} url={liveRelayUrl(location, import.meta.env.DEV)} />;
  }

  const gallery = createMemo(() => openGallery());
  return (
    <Loading>
      <Show when={gallery()}>
        {(opened) => (
          <LegoStudio
            gallery={opened()}
            applicationControls={
              <PwaControls pwa={pwa} classes={{ panelNote: styles.panelNote!, buildInfo: styles.buildInfo! }} />
            }
          />
        )}
      </Show>
    </Loading>
  );
}
