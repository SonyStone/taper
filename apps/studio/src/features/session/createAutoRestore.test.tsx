// @vitest-environment jsdom
import { gpuError } from '@taperpaint/solid-gpu/errors';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { engineError } from '../../shared/errors';
import { createAutoRestore } from './createAutoRestore';
import { createSessionErrors } from './createSessionErrors';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('restores after a device loss, waiting until the page is visible', async () => {
  let visibility: DocumentVisibilityState = 'hidden';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  const { errors, report, restore } = mount();

  report(gpuError('lost', 'The graphics device was disconnected.'));
  await Promise.resolve();
  flush();
  expect(restore).not.toHaveBeenCalled();

  visibility = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();
});

it('leaves other failures and a quick repeated loss to the error notice', async () => {
  vi.useFakeTimers();
  const { errors, report, restore } = mount();

  report(engineError('stopped', 'The drawing engine stopped.'));
  flush();
  report(gpuError('validation', 'Invalid pipeline.'));
  await Promise.resolve();
  flush();
  expect(restore).not.toHaveBeenCalled();

  report(gpuError('lost', 'Lost.'));
  await Promise.resolve();
  flush();
  errors.list().forEach(({ error }) => errors.dismiss(error));
  flush();
  vi.advanceTimersByTime(5_000);
  report(gpuError('lost', 'Lost again.'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();

  errors.list().forEach(({ error }) => errors.dismiss(error));
  flush();
  vi.advanceTimersByTime(30_000);
  report(gpuError('lost', 'Lost later.'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledTimes(2);
});

it('lets manual recovery or dismissal win before an automatic retry runs', async () => {
  const { errors, report, restore, restoreRenderer } = mount();
  const lost = gpuError('lost', 'Lost');
  report(lost);
  errors.dismiss(lost);
  await Promise.resolve();
  flush();
  expect(restore).not.toHaveBeenCalled();

  report(gpuError('lost', 'Lost again'));
  restoreRenderer();
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();
  expect(errors.latest()).toBeUndefined();
});

it('does not let another error stand in the way of the restart', async () => {
  const { errors, report, restore } = mount();
  report(gpuError('lost', 'Lost'));
  report(engineError('failed', 'Lake.png could not be saved.'));
  await Promise.resolve();
  flush();
  expect(restore).toHaveBeenCalledOnce();
  expect(errors.list().map(({ error }) => error.message)).toEqual(['Lake.png could not be saved.']);
});

it('cancels a pending retry if the engine stops or the session closes', async () => {
  const { errors, report, restore } = mount();
  const newer = engineError('stopped', 'Stopped');
  report(gpuError('lost', 'Lost'));
  report(newer);
  await Promise.resolve();
  flush();
  expect(errors.latest()).toBe(newer);
  expect(restore).not.toHaveBeenCalled();

  report(gpuError('lost', 'Lost'));
  dispose?.();
  dispose = undefined;
  await Promise.resolve();
  expect(restore).not.toHaveBeenCalled();
});

function mount() {
  let notices!: ReturnType<typeof createAutoRestore> & { errors: ReturnType<typeof createSessionErrors> };
  const restore = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    const errors = createSessionErrors();
    notices = { ...createAutoRestore(errors, restore), errors };
    return <div />;
  }, host);
  flush();
  return { ...notices, restore };
}
