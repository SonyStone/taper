import { Show } from 'solid-js';
import styles from './SmoothnessControls.module.css';

/** The switch of the smoothness log, with what can be done with it. */
export function SmoothnessControls(props: { on: boolean; dispatch: (operator: string) => void }) {
  return (
    <fieldset class={styles.controls}>
      <legend>Smoothness log · kept on this device</legend>
      <label>
        <input type="checkbox" checked={props.on} aria-describedby="smoothness-note" onChange={() => props.dispatch('smoothness.toggle')} />
        Note when Taper is slow
      </label>
      <p id="smoothness-note">
        Keeps times, counts and names of tools when the picture lags or something takes long. Nothing of your drawings is in it, and it is never sent anywhere.
      </p>
      <Show when={props.on}>
        <p>The part “It lagged” for the board notes a moment that felt slow.</p>
        <button type="button" onClick={() => props.dispatch('smoothness.export')}>Save the log…</button>
        <button type="button" onClick={() => props.dispatch('smoothness.clear')}>Clear the log</button>
      </Show>
    </fieldset>
  );
}
