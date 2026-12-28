import { supportsRawPointerUpdates } from '@taperpaint/core/input';
import { Show } from 'solid-js';
import type { DeveloperSettings } from './createDeveloperSettings';
import styles from './DeveloperControls.module.css';

/**
 * The switches for pen latency and for debugging the drawing engine, with its metrics. The host offers the interface's
 * own switches, the pointer indicator and the execution mode beside them.
 */
export function DeveloperControls(props: {
  settings: DeveloperSettings;
  /** The engine is ready; the wireframe waits for it. */
  ready: boolean;
  /** The engine runs in a Web Worker with an OffscreenCanvas. */
  workerEnabled: boolean;
  /** GPU cache bytes and the last frame's CPU submission time. */
  metrics: { gpu: number; ms: number };
  /**
   * Starts recording input for a bug report; the button is shown only when this is given,
   * which the studio does on the Vite dev server, where recordings are saved.
   */
  onRecordInput?: () => void;
}) {
  const rawSupported = supportsRawPointerUpdates();
  const inkSupported = 'ink' in navigator;

  return (
    <div class={styles.developer}>
      <fieldset class={styles.developerControls}>
        <legend>Pen latency · remembered on this device</legend>
        <Switch
          id="paint-developer-predict"
          checked={props.settings.predictStrokes()}
          onChange={props.settings.setPredictStrokes}
          label="Predict the pen ahead of the stroke"
          description="Draws the line a bit ahead, where the browser expects the pen. Try it if the line lags; it can overshoot on sharp stops."
        />
        <Switch
          id="paint-developer-ink"
          checked={props.settings.inkTrail()}
          onChange={props.settings.setInkTrail}
          label="Browser ink trail between frames"
          description={
            inkSupported
              ? 'The browser draws a plain line to the pen tip between frames. Try it if the line lags on slow devices.'
              : 'Not available in this browser. Where it is, the browser draws a plain line to the pen tip between frames.'
          }
        />
        <Switch
          id="paint-developer-warm"
          checked={props.settings.warmGpu()}
          onChange={props.settings.setWarmGpu}
          label="Warm the GPU while the pen hovers"
          description="Keeps the GPU busy while the pen hovers, so the first stroke starts faster. Off saves a little battery."
        />
      </fieldset>
      <fieldset class={styles.developerControls}>
        <legend>Engine and debugging</legend>
        <Switch
          id="paint-developer-tail"
          checked={props.settings.liveTail()}
          onChange={props.settings.setLiveTail}
          label="Live stroke tail"
          description="Shows the newest part of the stroke before smoothing settles it. Turn off only to compare; prediction needs it."
        />
        <Switch
          id="paint-developer-cursor"
          checked={props.settings.showPenCursor()}
          onChange={props.settings.setShowPenCursor}
          label="Show cursor while drawing with a pen"
          description="Keeps the brush outline visible while a pen draws; it is hidden by default so it does not cover the line."
        />
        <Switch
          id="paint-developer-quality"
          checked={props.settings.adaptiveQuality()}
          onChange={props.settings.setAdaptiveQuality}
          label="Adaptive brush quality"
          description="Zoomed out, brushes paint with less detail to stay fast. Turn off if those strokes look rough up close."
        />
        <Switch
          id="paint-developer-wireframe"
          checked={props.settings.debug()}
          disabled={!props.ready}
          onChange={props.settings.setDebug}
          label="Canvas wireframe and palm zone"
          description="Shows tiles, cache statistics and the palm rejection area over the canvas, to debug drawing or palms."
        />
        <Switch
          id="paint-developer-monitor"
          checked={props.settings.performanceMonitor()}
          onChange={props.settings.setPerformanceMonitor}
          label="Performance monitor"
          description="Shows how long each frame takes on the CPU and GPU, to measure speed. ?performance in the address opens it."
        />
      </fieldset>
      <dl>
        <div>
          <dt>Drawing engine</dt>
          <dd>{props.workerEnabled ? 'Worker · OffscreenCanvas' : 'Main thread · HTML canvas'}</dd>
        </div>
        <div>
          <dt>pointerrawupdate</dt>
          <dd>
            {rawSupported
              ? props.settings.rawReceived()
                ? 'Receiving pen events'
                : 'Available · waiting for pen'
              : 'Unavailable · using pointermove'}
          </dd>
        </div>
        <div>
          <dt>GPU resources</dt>
          <dd>{(props.metrics.gpu / 1024 / 1024).toFixed(1)} MiB</dd>
        </div>
        <div>
          <dt>Last frame submission</dt>
          <dd>{props.metrics.ms.toFixed(1)} ms</dd>
        </div>
      </dl>
      <Show when={props.onRecordInput}>
        {(record) => (
          <div class={styles.recording}>
            <button onClick={() => record()()}>Record input…</button>
            <p class={styles.panelNote}>
              Records pen, touch, mouse and keyboard input with a snapshot of the drawing, to reproduce a bug. Saved to
              <code>apps/studio/recordings</code> on the dev server.
            </p>
          </div>
        )}
      </Show>
      <p class={styles.panelNote}>
        Submission measures CPU preparation, not pen latency. The performance monitor adds the wait for GPU work.
        Execution mode stays in the URL; the other engine and debugging switches reset on reload.
      </p>
    </div>
  );
}

/**
 * A developer checkbox with its name and a one-line description below, which assistive technology reads with it.
 */
function Switch(props: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description: string;
}) {
  return (
    <div class={styles.option}>
      <label>
        <input
          type="checkbox"
          checked={props.checked}
          disabled={props.disabled}
          aria-describedby={`${props.id}-note`}
          onChange={(event) => props.onChange(event.currentTarget.checked)}
        />
        {props.label}
      </label>
      <p id={`${props.id}-note`} class={styles.optionNote}>
        {props.description}
      </p>
    </div>
  );
}
