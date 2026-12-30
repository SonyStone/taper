// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createRefineNear } from './createRefineNear';

it('tells where the pointer is only while strokes are painted in full, and once for a tile', () => {
  const [refining, setRefining] = createSignal(false);
  const [pointer, setPointer] = createSignal<{ x: number; y: number } | undefined>({ x: 10, y: 10 });
  const send = vi.fn();
  const told = () => send.mock.calls.splice(0).map(([{ at }]) => [at.x, at.y]);
  const dispose = createRoot((dispose) => {
    createRefineNear({ refining, pointer, send });
    return dispose;
  });
  const step = (change: () => void) => { change(); flush(); return told(); };
  expect(step(() => {})).toEqual([]);
  expect(step(() => setRefining(true))).toEqual([[128, 128]]);
  expect(step(() => setPointer({ x: 200, y: 40 }))).toEqual([]);
  expect(step(() => setPointer({ x: -5, y: 300 }))).toEqual([[-128, 384]]);
  expect(step(() => setPointer(undefined))).toEqual([]);
  expect(step(() => setRefining(false))).toEqual([]);
  expect(step(() => setPointer({ x: 1000, y: 0 }))).toEqual([]);
  dispose();
});
