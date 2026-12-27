import { createEffect, createSignal, deep, onSettled } from 'solid-js';
import type { BrushTipImage } from '../../../../lib/abr';
import { attachPreview } from '../../../brush-preview/client';
import type { PreviewResourceSource } from '../../../brush-preview/resources';
import { brushToFormValues } from '../../brush-form-schema';
import styles from './ResourceThumbnail.module.css';

/** Lazily renders a tip or texture on the shared worker; hidden picker items don't decode resources. */
export function ResourceThumbnail(props: {
  label: string;
  kind: 'tip' | 'dual' | 'pattern';
  tip?: BrushTipImage;
  hardness?: number;
  resources?: PreviewResourceSource;
}) {
  let canvas!: HTMLCanvasElement;
  const [visibleConnection, setVisibleConnection] = createSignal<ReturnType<typeof attachPreview>>();
  createEffect(
    () => {
      const connection = visibleConnection();
      if (!connection) {
        return;
      }

      const resources = props.resources;
      const args = [
        {
          values: {
            ...brushToFormValues({
              name: '',
              preset: { kind: 'brush', sourceId: 'preview' }
            }),
            hardness: props.hardness ?? 100
          },
          width: 96,
          height: 96,
          dpr: 1,
          color: '#ffffff',
          background: '#282828',
          opacity: 1,
          flow: 1,
          resourcePreview: props.kind
        },
        deep(props.tip),
        1,
        { ...resources, pattern: deep(resources?.pattern), dualSample: deep(resources?.dualSample) }
      ] as const;
      return { connection, args };
    },
    (frame) => {
      if (frame) {
        frame.connection.update(...frame.args);
      }
    }
  );

  onSettled(() => {
    const connection = attachPreview(canvas);
    const observer = new IntersectionObserver(([entry]) => {
      setVisibleConnection(entry?.isIntersecting ? connection : undefined);
      if (!entry?.isIntersecting) {
        connection.pause();
      }
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      connection.dispose();
    };
  });
  return (
    <canvas
      ref={canvas}
      class={styles.resourceThumbnail}
      role="img"
      aria-label={props.label}
      data-preview-state="waiting"
    />
  );
}
