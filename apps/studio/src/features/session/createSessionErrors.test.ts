// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { gpuError } from '@taperpaint/solid-gpu/errors';
import { engineError } from '../../shared/errors';
import { commandSource, createSessionErrors, savingSource } from './createSessionErrors';

it('keeps errors of different causes side by side, where the second used to wipe the first', () => {
  const { errors, messages } = make();
  errors.report(engineError('failed', 'Broken.psd is no drawing.'), commandSource('file.import', { file: new File([], 'Broken.psd') }));
  errors.report(engineError('unsaved', 'No room.'));
  errors.report({ kind: 'lego', code: 'storage', message: 'Board changes cannot be saved.' });
  expect(messages()).toEqual(['Broken.psd is no drawing.', 'No room.', 'Board changes cannot be saved.']);
  expect(errors.latest()?.kind).toBe('lego');
});

it('takes an error away once its cause is gone, and only that one', () => {
  const { errors, messages } = make();
  errors.report(engineError('unsaved', 'No room.'));
  errors.report(engineError('failed', 'There is nothing to export yet.'), commandSource('file.exportPsd'));
  errors.clear(savingSource);
  expect(messages()).toEqual(['There is nothing to export yet.']);
  errors.clear(commandSource('file.exportPng'));
  expect(messages()).toHaveLength(1);
  errors.clear(commandSource('file.exportPsd'));
  expect(messages()).toEqual([]);
});

it('puts a later error of one source in the place of the one before', () => {
  const { errors, messages } = make();
  errors.report(engineError('unsaved', 'No room.'));
  errors.report(engineError('unsaved', 'The disk is gone.'));
  expect(messages()).toEqual(['The disk is gone.']);
  // The engine is in one state: what stopped it later is what has to be dealt with.
  errors.report(gpuError('lost', 'Lost.'));
  errors.report(engineError('stopped', 'Stopped.'));
  expect(messages()).toEqual(['The disk is gone.', 'Stopped.']);
});

it('shows a failure once that the engine and the command both report, whichever comes first', () => {
  const { errors, messages } = make();
  const source = commandSource('file.import');
  errors.report(engineError('failed', 'Corrupt drawing'));
  errors.report(engineError('failed', 'Corrupt drawing'), source);
  errors.report(engineError('failed', 'Corrupt drawing'));
  expect(messages()).toEqual(['Corrupt drawing']);
  errors.clear(source);
  expect(messages()).toEqual([]);
});

it('learns which command failed from its outcome, so that the next success takes the error away', () => {
  const { errors, messages } = make();
  errors.report(engineError('failed', 'The active layer is empty.'));
  errors.attribute('The active layer is empty.', commandSource('transform.toggle'));
  errors.attribute('Nothing says this.', commandSource('layer.add'));
  expect(messages()).toEqual(['The active layer is empty.']);
  // It is still the same one, which is told once.
  expect(errors.list()).toMatchObject([{ id: 1, source: 'transform.toggle' }]);
  errors.clear(commandSource('transform.toggle'));
  expect(messages()).toEqual([]);
});

it('keeps what failed for good when another engine starts', () => {
  const { errors, messages } = make();
  errors.report(engineError('stopped', 'Stopped.'));
  errors.report(engineError('unsaved', 'No room.'));
  errors.report(engineError('disconnected', 'The engine changed.'));
  errors.report(engineError('failed', 'Lake.png could not be saved.'));
  errors.engineStarts();
  expect(messages()).toEqual(['Lake.png could not be saved.']);
});

it('lets the user put away one error and keep the others', () => {
  const { errors, messages } = make();
  const first = engineError('failed', 'One');
  errors.report(first);
  errors.report(engineError('failed', 'Two'));
  errors.dismiss(first);
  expect(messages()).toEqual(['Two']);
});

function make() {
  const errors = createRoot(createSessionErrors);
  return {
    errors,
    messages: () => {
      flush();
      return errors.list().map(({ error }) => error.message);
    }
  };
}
