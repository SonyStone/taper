// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { DeveloperControls } from './DeveloperControls';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([true, false])('shows raw support (%s), and switches its controls', (supported) => {
  vi.stubGlobal('isSecureContext', supported);
  vi.stubGlobal('onpointerrawupdate', null);
  const [pointerDebug, setPointerDebug] = createSignal(false);
  const [debug, setDebug] = createSignal(false);
  const [adaptiveQuality, setAdaptiveQuality] = createSignal(false);
  const [liveTail, setLiveTail] = createSignal(true);
  const [showPenCursor, setShowPenCursor] = createSignal(false);
  const [predictStrokes, setPredictStrokes] = createSignal(false);
  const [inkTrail, setInkTrail] = createSignal(false);
  const [warmGpu, setWarmGpu] = createSignal(true);
  const [rawReceived, setRawReceived] = createSignal(false);
  const [performanceMonitor, setPerformanceMonitor] = createSignal(false);
  const onRecordInput = vi.fn();
  const settings = {
    pointerDebug,
    setPointerDebug,
    debug,
    setDebug,
    adaptiveQuality,
    setAdaptiveQuality,
    liveTail,
    setLiveTail,
    showPenCursor,
    setShowPenCursor,
    predictStrokes,
    setPredictStrokes,
    inkTrail,
    setInkTrail,
    warmGpu,
    setWarmGpu,
    performanceMonitor,
    setPerformanceMonitor,
    rawReceived,
    faceMode: createSignal<'dom'>('dom')[0],
    setFaceMode: vi.fn(),
    markRawReceived: () => setRawReceived(true)
  };
  dispose = render(
    () => (
      <DeveloperControls
        settings={settings}
        ready
        workerEnabled
        metrics={{ gpu: 1048576, ms: 1.2 }}
        onRecordInput={onRecordInput}
      />
    ),
    document.body
  );
  flush();
  const controls = document.body;
  expect(controls.textContent).toContain(supported ? 'Available · waiting for pen' : 'Unavailable · using pointermove');
  setRawReceived(true);
  flush();
  expect(controls.textContent).toContain(supported ? 'Receiving pen events' : 'Unavailable · using pointermove');
  const inputs = [...controls.querySelectorAll('input')];
  const [predict, ink, warm, tail, cursor, quality, wireframe, monitor] = inputs;
  // Every switch is described by its own line.
  for (const input of inputs) {
    const note = document.getElementById(input.getAttribute('aria-describedby')!);
    expect(note?.textContent?.length).toBeGreaterThan(20);
  }
  expect(predict!.closest('fieldset')!.textContent).toContain('remembered on this device');
  wireframe!.click();
  tail!.click();
  predict!.click();
  ink!.click();
  warm!.click();
  cursor!.click();
  quality!.click();
  monitor!.click();
  flush();
  expect([predictStrokes(), inkTrail(), warmGpu()]).toEqual([true, true, false]);
  expect(adaptiveQuality()).toBe(true);
  expect(controls.textContent).toContain('Worker · OffscreenCanvas');
  expect(debug()).toBe(true);
  expect(liveTail()).toBe(false);
  expect(showPenCursor()).toBe(true);
  expect(performanceMonitor()).toBe(true);
  controls.querySelector<HTMLButtonElement>('button')!.click();
  expect(onRecordInput).toHaveBeenCalledOnce();
});
