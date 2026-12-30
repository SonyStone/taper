// @vitest-environment jsdom
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { TracedShape } from '@taperpaint/geometry';
import { err, ok } from 'neverthrow';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { engineError } from '../../shared/errors';
import { createTrace } from './createTrace';
import type { TraceCommand, TracePicture } from './traceEdit';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const picture: TracePicture = { left: 100, top: 50, width: 40, height: 20, scale: 2, pixels: new Uint8Array(3200) };

function mount() {
  const [revision, setRevision] = createSignal(1);
  const sent: Exclude<TraceCommand, { action: 'read' }>[] = [];
  const send = vi.fn(async (command: Exclude<TraceCommand, { action: 'read' }>): Promise<OperationSettlement> => {
    sent.push(command);
    return { status: 'committed' };
  });
  const read = vi.fn(async (): Promise<Awaited<ReturnType<Parameters<typeof createTrace>[0]['read']>>> => ok(picture));
  /** Answers of the thread, given by hand. */
  const asked: { kind: string; value: number; answer: (shapes: TracedShape[]) => void }[] = [];
  const tracer = {
    darkness: Promise.resolve(102),
    trace: vi.fn((kind: 'areas' | 'lines', value: number) => new Promise<readonly TracedShape[]>((answer) => { asked.push({ kind, value, answer }); })),
    close: vi.fn()
  };
  const onError = vi.fn();
  const trace = createRoot((stop) => {
    dispose = stop;
    return createTrace({ read, send, open: () => tracer, drawing: revision, onError });
  });
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    flush();
  };
  return { trace, sent, send, read, asked, tracer, onError, setRevision, settle };
}

it('shows shapes where the picture is, follows the settings, and keeps the shapes', async () => {
  const { trace, sent, asked, tracer, settle } = mount();
  void trace.start();
  flush();
  expect(trace.view()).toMatchObject({ kind: 'areas', busy: true, count: 0 });
  await settle();
  expect(asked).toMatchObject([{ kind: 'areas', value: 184 }]);
  expect(trace.view()).toMatchObject({ detail: 60, darkness: 40 });

  // Of settings that change while shapes are made only the last ones count, and what was made for others does not show.
  void trace.update({ detail: 70 });
  void trace.update({ detail: 80 });
  asked[0]!.answer([area]);
  await settle();
  expect(asked.map(({ value }) => value)).toEqual([184, 232]);
  expect(sent).toEqual([]);
  expect(await trace.finish()).toBeUndefined();
  asked[1]!.answer([area, { ...area, opacity: 0.5 }]);
  await settle();
  expect(trace.view()).toMatchObject({ busy: false, count: 2 });
  expect(sent).toMatchObject([{ action: 'show', shapes: [
    { fill: '#102030', matrix: [1, 0, 0, 1, 104, 52], geometry: { subpaths: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }] }] } },
    { fill: '#102030', opacity: 0.5 }
  ] }]);

  void trace.update({ kind: 'lines' });
  await settle();
  expect(asked[2]).toMatchObject({ kind: 'lines', value: 102 });
  asked[2]!.answer([{ color: '#000000', opacity: 1, width: 3, lines: [{ closed: false, start: { x: 0, y: 0 }, curves: [straight(0, 0, 9, 0)], widths: [{ at: 0, share: 0.5 }, { at: 1, share: 1 }] }] }]);
  await settle();
  expect(sent[1]).toMatchObject({ shapes: [{ stroke: { color: '#000000', width: 6 }, geometry: { subpaths: [{ closed: false, widths: [{ at: 0, left: 0.5, right: 0.5 }, { at: 1, left: 1, right: 1 }] }] } }] });
  expect(await trace.finish()).toEqual({ status: 'committed' });
  flush();
  expect(sent.at(-1)).toEqual({ action: 'keep' });
  expect(trace.view()).toBeUndefined();
  expect(tracer.close).toHaveBeenCalledOnce();
});

it('shows the picture while a pen is down, and nothing is drawn meanwhile', async () => {
  const { trace, sent, asked, settle } = mount();
  expect(trace.canvasAction.enabled({ pointerType: 'pen' })).toBe(false);
  void trace.start();
  await settle();
  // Nothing to compare yet.
  trace.canvasAction.run();
  trace.canvasAction.end();
  asked[0]!.answer([area]);
  await settle();
  expect(trace.canvasAction.enabled({ pointerType: 'touch' })).toBe(false);
  expect(trace.canvasAction.enabled({ pointerType: 'pen' })).toBe(true);
  trace.canvasAction.run();
  trace.canvasAction.end();
  expect(sent.slice(1)).toEqual([{ action: 'compare', on: true }, { action: 'compare', on: false }]);
});

it('ends with an undo or a change of the drawing, whatever is under way', async () => {
  const { trace, sent, asked, tracer, onError, setRevision, settle } = mount();
  void trace.start();
  await settle();
  expect(trace.step('undo')).toBe(true);
  expect(trace.step('undo')).toBe(false);
  asked[0]!.answer([area]);
  await settle();
  expect(sent).toEqual([{ action: 'cancel' }]);

  void trace.start();
  await settle();
  asked[1]!.answer([area]);
  await settle();
  setRevision(2);
  await settle();
  expect(trace.view()).toBeUndefined();
  // The engine dropped what it showed by itself.
  expect(sent.map(({ action }) => action)).toEqual(['cancel', 'show']);
  expect(tracer.close).toHaveBeenCalledTimes(2);
  expect(onError).not.toHaveBeenCalled();
});

it('tells why there are no shapes', async () => {
  const { trace, read, send, asked, onError, settle } = mount();
  void trace.start();
  await settle();
  asked[0]!.answer([]);
  await settle();
  expect(trace.view()).toMatchObject({ busy: false, count: 0, problem: 'none' });
  void trace.update({ detail: 100 });
  await settle();
  asked[1]!.answer(Array.from({ length: 5001 }, () => area));
  await settle();
  expect(trace.view()).toMatchObject({ count: 0, problem: 'many' });

  send.mockResolvedValueOnce({ status: 'rolled-back', reason: 'The drawing changed.' });
  void trace.update({ detail: 10 });
  await settle();
  asked[2]!.answer([area]);
  await settle();
  expect(trace.view()).toBeUndefined();
  expect(onError).toHaveBeenCalledOnce();

  read.mockResolvedValueOnce(err(engineError('failed', 'Nothing is painted on this layer.')));
  await trace.start();
  flush();
  expect(trace.view()).toBeUndefined();
  expect(onError.mock.lastCall![0]).toMatchObject({ message: 'Nothing is painted on this layer.' });
});

const straight = (x: number, y: number, tx: number, ty: number) => [{ x, y }, { x: tx, y: ty }, { x: tx, y: ty }] as const;
const area: TracedShape = {
  color: '#102030', opacity: 1,
  lines: [{ closed: true, start: { x: 2, y: 1 }, curves: [straight(2, 1, 12, 1), straight(12, 1, 12, 6), straight(12, 6, 2, 1)], widths: [] }]
};
