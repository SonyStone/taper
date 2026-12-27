import { createPressureCalibration, PressureCalibration } from '@taperpaint/pressure-calibration';
import styles from './PressurePage.module.css';

/**
 * Pen pressure calibration on a page of its own, without loading the editor. A curve saved here applies to Paint's
 * strokes on this device. The test canvas draws with a plain round brush.
 */
export function PressurePage() {
  const calibration = createPressureCalibration();

  return (
    <main class={styles.page}>
      <h1>Pen pressure</h1>
      <p class={styles.lead}>
        Calibrates this device's pen for every brush in Taper.{' '}
        {calibration.calibration() ? 'The pen is calibrated.' : 'The pen is not calibrated yet.'}{' '}
        <a href="./">Open Taper</a>
      </p>
      <PressureCalibration
        saved={calibration.calibration()?.curve}
        onSave={calibration.save}
        onReset={calibration.reset}
      />
    </main>
  );
}
