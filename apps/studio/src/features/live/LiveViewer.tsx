import { defaultBrush } from '@taperpaint/core/brush';
import { worldToScreen } from '@taperpaint/core/camera';
import { createEffect, createSignal, Show } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import { createPaintCamera, createViewSize } from '../camera';
import { type CanvasInput, PaintCanvas } from '../canvas';
import { createPaintEngine } from '../engine';
import { createNotifications, NotificationLayer } from '../notifications';
import { cursors } from '../pointers';
import { createLiveWatch, followCamera } from './createLiveWatch';
import styles from './Live.module.css';

/**
 * Watches an author draw live in room `room`: a canvas of its own engine, whose drawing is kept in memory, showing the
 * author's drawing as the author's view shows it, with the author's pen, and the session's state in the corner. The
 * viewer cannot draw.
 */
export function LiveViewer(props: { room: string; url: string }) {
  const [error, setError] = createSignal<PaintError>();
  const engine = createPaintEngine({
    settings: { debug: () => false, liveTail: () => true, adaptiveQuality: () => true },
    onError: setError,
    // Every viewer tab keeps its own copy, in memory.
    storageName: `live:${props.room}:${crypto.randomUUID().slice(0, 8)}`
  });
  const [stage, setStage] = createSignal<HTMLElement>();
  const size = createViewSize(stage);
  const camera = createPaintCamera({
    restored: () => undefined,
    size,
    ready: engine.canEdit,
    send: engine.send
  });
  const watch = createLiveWatch({
    url: props.url,
    room: props.room,
    ready: engine.canEdit,
    apply: (state) => engine.send({ type: 'live-apply', state })
  });
  createEffect(
    () => watch.view() && { author: watch.view()!, size: size() },
    (follow) => {
      if (follow) {
        camera.navigate(followCamera(follow.author, follow.size));
      }
    }
  );
  // The viewer only looks; input neither draws nor moves the view, which follows the author.
  const input: CanvasInput = {
    camera: camera.current,
    size,
    brush: defaultBrush,
    ready: () => false,
    navigate: () => {},
    send: () => {},
    cursor: () => {}
  };
  const notifications = createNotifications();
  notifications.follow(() => {
    const live = watch.status() === 'open' && watch.author();
    const refused = watch.error();
    const failure = error();
    return [
      refused
        ? { id: 'refused', kind: 'error', text: refused, closable: false, concludes: 'live' }
        : {
            id: 'live', kind: 'state', icon: 'live', tone: live ? 'bad' : 'plain',
            text: [
              watch.status() !== 'open' ? 'Connecting…' : live ? 'Live' : 'The author is away',
              ...(watch.viewers() > 1 ? [`${watch.viewers()} watching`] : [])
            ].join(' · ')
          },
      ...(failure ? [{ id: 'failure', kind: 'error', text: failure.message, occasion: failure } as const] : [])
    ];
  });

  return (
    <div class={styles.viewer}>
      <main ref={setStage} class={styles.stage} aria-label="Live drawing">
        <Show when={engine.session()} keyed>
          {(session) => (
            <PaintCanvas
              connect={(element) => engine.connect(element, session.mode)}
              input={input}
              cursor={cursors.arrow}
            />
          )}
        </Show>
        <Show when={watch.pointer()}>
          {(pointer) => {
            const at = () => worldToScreen(pointer().point, camera.camera(), size());
            const diameter = () => Math.max(6, pointer().size * camera.camera().zoom);
            return (
              <div
                class={styles.pointer}
                data-contact={pointer().contact ? 'true' : 'false'}
                style={{
                  left: `${at().x}px`,
                  top: `${at().y}px`,
                  width: `${diameter()}px`,
                  height: `${diameter()}px`
                }}
              />
            );
          }}
        </Show>
      </main>
      <NotificationLayer notifications={notifications} place={corner} />
    </div>
  );
}

const corner = { x: 0, y: 0 };
