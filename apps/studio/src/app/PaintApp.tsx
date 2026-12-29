import { registerSW } from 'virtual:pwa-register';
import { createMemo, createSignal, latest, Loading, Show } from 'solid-js';
import { openGallery } from '../features/gallery';
import { liveRelayUrl, LiveViewer, watchedRoom } from '../features/live';
import { createPwa, PwaControls, UpdatedNotice } from '../features/pwa';
import type { ReloadGuard } from '../features/session';
import { LegoStudio } from '../variants/lego/LegoStudio';
import styles from './PaintApp.module.css';

/**
 * The editor on the drawing this device had open last, with its gallery, the standalone app's service worker and its
 * File menu controls; or for `?watch=` a live drawing.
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

  const gallery = createMemo(() => openGallery());
  return (
    <Loading>
      <Show when={gallery()}>
        {(opened) => (
          <LegoStudio
            gallery={opened()}
            onDrawing={setDrawing}
            notice={<Show when={pwa.updated()}><UpdatedNotice /></Show>}
            applicationControls={
              <PwaControls pwa={pwa} classes={{ panelNote: styles.panelNote!, buildInfo: styles.buildInfo! }} />
            }
          />
        )}
      </Show>
    </Loading>
  );
}
