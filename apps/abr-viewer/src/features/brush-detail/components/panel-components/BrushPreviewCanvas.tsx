import type { ColorMixing } from '@taperpaint/abr-brush/effects';
import { createEffect, createSignal, deep, onSettled, Show } from 'solid-js';
import type { BrushWithPreview } from '../../../../lib/abr';
import { attachPreview } from '../../../brush-preview/client';
import { brushPreviewResources } from '../../../brush-preview/resources';
import type { PreviewPoint } from '../../../brush-preview/stroke';
import { thumbnailSize } from '../../../brush-preview/thumbnail-cache';
import type { BrushFormValues } from '../../brush-form-schema';
import { previewAppearance } from '../../preview-appearance';
import styles from './BrushPreviewCanvas.module.css';

/** Canvas and optional pointer input; rendering runs through the shared preview service. */
export function BrushPreviewCanvas(props: BrushPreviewCanvasProps) {
  const [warning, setWarning] = createSignal('');
  let canvas!: HTMLCanvasElement;
  let container!: HTMLDivElement;
  let connection: ReturnType<typeof attachPreview> | undefined;
  const [size, setSize] = createSignal<{ width: number; dpr: number }>();
  let rasterWidth = 0;
  let pointer: number | undefined;
  const stop = () => {
    pointer = undefined;
    connection?.finish();
  };

  createEffect(
    () => {
      const measured = size();
      const height = props.height ?? 100;
      if (!measured || height < 1) {
        return;
      }

      const thumbnail = props.thumbnail === true;
      const width = thumbnail ? (rasterWidth = thumbnailSize(measured.width, rasterWidth)) : measured.width;
      if (width < 1) {
        return;
      }

      const dpr = Math.min(measured.dpr, 2, 2048 / width, 512 / height);
      // Read the form once in the tracked scope and send plain data to the worker.
      const values = deep(props.values);
      const resources = brushPreviewResources(props.brush);
      return [
        {
          ...previewAppearance(values, {
            thumbnail,
            brushColor: props.brushColor,
            secondaryColor: props.secondaryColor
          }),
          colorMixing: thumbnail ? 'classic' : props.colorMixing,
          width: Math.max(1, Math.round(width * dpr)),
          height: Math.max(1, Math.round(height * dpr)),
          dpr,
          background: props.backgroundColor ?? '#333333',
          flow: values.tool.flow / 100,
          opacity: values.tool.opacity / 100
        },
        deep(props.brush.tipImage),
        props.priority ?? 0,
        { ...resources, pattern: deep(resources.pattern), dualSample: deep(resources.dualSample) },
        thumbnail
      ] as const;
    },
    (frame) => {
      if (frame) {
        connection?.update(...frame);
      }
    }
  );

  onSettled(() => {
    connection = attachPreview(canvas);
    const status = new MutationObserver(() => setWarning(canvas.dataset.previewReason ?? ''));
    if (props.interactive) {
      status.observe(canvas, { attributes: true, attributeFilter: ['data-preview-reason'] });
    }
    let visible = false;
    const refresh = () => {
      const width = container.clientWidth;
      setSize(visible && width > 0 ? { width, dpr: window.devicePixelRatio || 1 } : undefined);
    };
    const resize = new ResizeObserver(refresh);
    resize.observe(container);
    const intersection = new IntersectionObserver((entries) => {
      const next = entries[0]?.isIntersecting ?? false;
      if (visible && !next) {
        connection!.pause();
      }
      visible = next;
      refresh();
    });
    intersection.observe(container);
    window.addEventListener('resize', refresh);
    return () => {
      stop();
      status.disconnect();
      resize.disconnect();
      intersection.disconnect();
      window.removeEventListener('resize', refresh);
      connection?.dispose();
      connection = undefined;
    };
  });
  function samples(event: PointerEvent): PreviewPoint[] {
    const bounds = canvas.getBoundingClientRect();
    const coalesced = event.getCoalescedEvents?.();
    return (coalesced?.length ? coalesced : [event]).map((point) => ({
      x: (point.clientX - bounds.left) / bounds.width,
      y: (point.clientY - bounds.top) / bounds.height,
      pressure: point.pointerType === 'pen' ? point.pressure : 1,
      pointerType: point.pointerType,
      tiltX: point.tiltX,
      tiltY: point.tiltY,
      tangentialPressure: point.pointerType === 'pen' ? point.tangentialPressure : undefined,
      rotation: point.twist,
      time: point.timeStamp
    }));
  }

  return (
    <div
      ref={(element) => {
        container = element;
      }}
      class="bg-ps-bg-dark border-ps-border relative w-full overflow-hidden rounded border"
      style={{ height: `${props.height ?? 100}px`, 'background-color': props.backgroundColor ?? '#333333' }}
    >
      <canvas
        onPointerDown={(event) => {
          if (!props.interactive) {
            return;
          }
          stop();
          canvas.setPointerCapture(event.pointerId);
          pointer = event.pointerId;
          connection?.begin(samples(event));
        }}
        onPointerMove={(event) => {
          if (pointer === event.pointerId) {
            connection?.add(samples(event));
          }
        }}
        onPointerUp={(event) => {
          if (pointer === event.pointerId) {
            connection?.add(samples(event));
            stop();
          }
        }}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onDblClick={() => {
          connection?.pause();
          setSize((current) => current && { ...current });
        }}
        title={props.interactive ? 'Draw to test. Double-click to restore the sample stroke.' : undefined}
        ref={(element) => {
          canvas = element;
        }}
        class="block"
        role="img"
        aria-label={`${props.brush.name} stroke preview`}
        style={{
          width: '100%',
          height: '100%',
          'touch-action': props.interactive ? 'none' : 'auto',
          cursor: props.interactive ? 'crosshair' : 'default'
        }}
        data-preview-state="waiting"
      />
      <Show when={props.interactive && warning()}>
        <span class={styles.previewWarning} role="status">
          {warning()}
        </span>
      </Show>
      <Show when={props.interactive && props.values.tool.type === 'MixB'}>
        <span class={styles.previewToolNote}>
          Mixes a sample image. Each stroke starts with fresh foreground paint.
        </span>
      </Show>
      <Show when={props.interactive && props.values.tool.type === 'SmTl'}>
        <span class={styles.previewToolNote}>
          Smudges a sample image. The tinted band has two layers. Each stroke starts fresh.
        </span>
      </Show>
      <Show when={props.interactive && ['ShTl', 'BlTl'].includes(props.values.tool.type)}>
        <span class={styles.previewToolNote}>
          Filters a sample image. The tinted band has two layers. Each stroke starts fresh.
        </span>
      </Show>
      <Show when={props.interactive && props.values.tool.type === 'ErTl'}>
        <span class={styles.previewToolNote}>
          {props.values.tool.eraseToHistory
            ? 'Restores the sample layer from transparency. Each stroke starts fresh.'
            : 'Erases the sample layer to transparency. Each stroke starts fresh.'}
        </span>
      </Show>
    </div>
  );
}

/** CSS dimensions and colors affect presentation; priority puts the selected brush ahead of thumbnails. */
export type BrushPreviewCanvasProps = {
  brush: BrushWithPreview;
  values: BrushFormValues;
  height?: number;
  backgroundColor?: string;
  brushColor?: string;
  /** Runtime Normal-mode blending; thumbnails stay neutral and Classic. */
  colorMixing?: ColorMixing;
  /** Neutral library swatch; does not change saved colors, mode, or the interactive preview. */
  thumbnail?: boolean;
  priority?: number;
  secondaryColor?: string;
  interactive?: boolean;
};
