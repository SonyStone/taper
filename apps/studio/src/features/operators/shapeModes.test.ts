import { flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { shapeModes } from '../shape-modes';
import { defineShapeMode, type OpenShapeMode, type ShapeModeContext, type ShapeModeHost } from '../shapes';
import { createOperatorDispatcher, createOperatorRegistry } from './createOperatorRegistry';
import { paintKeymap } from './createPaintShortcuts';

it('names commands of the mode itself for its keys and its button, and every mode, letter and command once', () => {
  for (const { id, keys, start, operators } of shapeModes) {
    const own = operators.map((operator) => operator.id);
    expect([...Object.values(keys), ...(start ? [start.operator] : [])].filter((operator) => !own.includes(operator)), id).toEqual([]);
  }

  const once = (names: readonly string[]) => expect(names).toEqual([...new Set(names)]);
  once(shapeModes.map(({ id }) => id));
  once(shapeModes.flatMap(({ operators }) => operators.map(({ id }) => id)));
  once(shapeModes.flatMap(({ choice }) => (choice?.key ? [`${choice.key.shift ? 'Shift+' : ''}${choice.key.letter}`] : [])));
});

it('takes what is begun and ended before what stays chosen, which would hold its contacts back', () => {
  const chosen = shapeModes.findIndex(({ choice }) => choice);
  expect(shapeModes.slice(chosen).filter(({ start }) => start)).toEqual([]);
});

it('gives the keys of the modes to the editor, and a letter with Shift before the tool on the same one', () => {
  for (const { choice, keys } of shapeModes) {
    for (const operator of [...Object.values(keys), ...(choice?.key ? [choice.operator] : [])]) {
      expect(paintKeymap.filter((binding) => binding.operator === operator), operator).toHaveLength(1);
    }
  }

  const press = (key: string, shiftKey: boolean) => ({ event: { key, shiftKey } as KeyboardEvent, key, modifier: false, plain: true });
  const first = (key: string, shiftKey: boolean) => paintKeymap.find(({ match }) => match(press(key, shiftKey)))?.operator;
  expect([first('g', true), first('g', false), first('w', true), first('w', false)]).toEqual([
    'tool.chooseShapeGradient', 'tool.choose', 'tool.chooseWidths', 'tool.chooseWand'
  ]);
});

it('runs the commands of a mode on the controller of its own session, and not at all without one', async () => {
  const stamp = vi.fn();
  const mode = defineShapeMode({
    id: 'stamp',
    create: () => {
      let count = 0;
      return { count: () => count, add: () => { stamp(++count); }, canvasAction: { enabled: () => false, run: () => {} } };
    },
    operators: (operator) => [
      operator({ id: 'stamp.add', label: 'Stamp', when: (own) => own.count() < 2, run: (own) => own.add() })
    ]
  });
  const session = (open?: OpenShapeMode) => createOperatorDispatcher<ShapeModeContext & { engine?: undefined }>(
    { shapes: { update: vi.fn(), chosen: () => [] }, chooseTool: vi.fn(), ...(open && { shapeModes: [open] }) } as never,
    createOperatorRegistry(mode.operators) as never, { onError: vi.fn() }
  );
  const [one, other, none] = [session(mode.open({} as ShapeModeHost)), session(mode.open({} as ShapeModeHost)), session()];
  await one.dispatch('stamp.add', undefined, { source: 'session' });
  await one.dispatch('stamp.add', undefined, { source: 'session' });
  await other.dispatch('stamp.add', undefined, { source: 'session' });
  flush();
  expect(stamp.mock.calls).toEqual([[1], [2], [1]]);
  expect([one, other, none].map(({ canRun }) => canRun('stamp.add'))).toEqual([false, true, false]);
});
