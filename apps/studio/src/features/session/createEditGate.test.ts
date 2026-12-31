// @vitest-environment jsdom
import { defaultCamera } from '@taperpaint/core/camera';
import { createDocument } from '@taperpaint/core/document';
import type { EditReceipt } from '@taperpaint/core/protocol';
import { summarizeSelection, emptySelection } from '@taperpaint/core/selectionMask';
import { err, ok, type Result } from 'neverthrow';
import type { ActiveModal } from '@taperpaint/core/operations/modal';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineError, type PaintError } from '../../shared/errors';
import { OperatorUnavailable } from '../operators';
import { createTransform } from '../transform';
import { createEditGate, createModalFinishes, type EditCommand } from './createEditGate';
import { createSessionOverlays } from './createSessionOverlays';

afterEach(() => vi.unstubAllGlobals());

function setup(overrides: {
  transformActive?: boolean;
  localUndoOpen?: boolean;
  selectionBusy?: boolean;
  transform?: Parameters<typeof createEditGate>[0]['transform'];
  localUndo?: Parameters<typeof createEditGate>[0]['localUndo'];
  text?: Partial<Parameters<typeof createEditGate>[0]['text']>;
  session?: Parameters<typeof createEditGate>[0]['engine']['session'];
  selection?: Parameters<typeof createEditGate>[0]['selection'];
  finishes?: ReturnType<typeof createModalFinishes>;
  active?: () => ReadonlySet<ActiveModal>;
  opening?: boolean;
} = {}) {
  const send = vi.fn<(command: EditCommand) => void>();
  const cancelSelection = vi.fn();
  const cancelTransform = vi.fn<Parameters<typeof createEditGate>[0]['transform']['cancel']>(async () => ok(undefined));
  const endTransform = vi.fn<Parameters<typeof createEditGate>[0]['transform']['end']>(async () => ok(undefined));
  const cancelLocalUndo = vi.fn<Parameters<typeof createEditGate>[0]['localUndo']['cancel']>(async () => ok(undefined));
  const recordCommand = vi.fn();
  const operate = vi.fn(async () => ({ status: 'committed' as const }));

  const gate = createEditGate({
    engine: { send, operate, runEdit: vi.fn(), session: overrides.session ?? (() => engineSession), opening: () => !!overrides.opening },
    selection: overrides.selection ?? { cancel: cancelSelection, action: vi.fn() },
    transform: overrides.transform ?? { cancel: cancelTransform, end: endTransform },
    localUndo: overrides.localUndo ?? { cancel: cancelLocalUndo },
    text: { settle: () => undefined, step: () => false, isWriting: () => false, ...overrides.text },
    active: overrides.active ?? (() => {
      const result = new Set<ActiveModal>();
      if (overrides.transformActive) {
        result.add('transform');
      }
      if (overrides.localUndoOpen) {
        result.add('localUndo');
      }
      if (overrides.selectionBusy) {
        result.add('selectionEdit');
      }
      return result;
    }),
    recorder: { command: recordCommand },
    finishes: overrides.finishes ?? createModalFinishes()
  });

  return { gate, send, operate, cancelSelection, cancelTransform, cancelLocalUndo, recordCommand };
}

describe('createEditGate', () => {
  it('changes and saves nothing while the picture of a file that is being opened shows, but moves the view and ends a stroke', async () => {
    const { gate, send, operate, recordCommand } = setup({ opening: true });
    const held = { status: 'refused', code: 'disabled', reason: 'Wait until the layers of the file have loaded.' };

    const operations = [
      { id: 'history.undo' }, { id: 'file.download' }, { id: 'layer.action', params: { type: 'add' } }, { id: 'file.folder', params: { action: 'unlink' } }
    ] as const;
    for (const operation of operations) {
      await expect(gate.operate(operation, 'held')).resolves.toEqual(held);
    }

    await expect(gate.selectionAction('delete', 'held')).resolves.toEqual(held);
    await expect(gate.runEdit({ type: 'edit', edit: 'fill', command: {} })).resolves.toMatchObject(held);
    expect(gate.edit({ type: 'begin' } as EditCommand)).toBeInstanceOf(OperatorUnavailable);
    expect(gate.canTapHistory(2, true)).toBe(false);
    expect(operate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(recordCommand).not.toHaveBeenCalled();

    // One that began before the picture came goes on, or the engine would wait for its end.
    gate.edit({ type: 'end' } as EditCommand);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'end' });
    await expect(gate.operate({ id: 'smartObject.shadeAround', params: { on: true } }, 'view')).resolves.toEqual({ status: 'committed' });
  });

  it('records and forwards a correlated Undo to the engine', async () => {
    const { gate, operate, recordCommand } = setup();
    const command = { type: 'operation', requestId: 'undo', operation: { id: 'history.undo' } };

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({ status: 'committed' });
    expect(recordCommand).toHaveBeenCalledWith(command);
    expect(operate).toHaveBeenCalledWith(command);
  });

  it('intercepts undo to cancel an open local-undo session before forwarding', async () => {
    const { gate, operate, cancelLocalUndo } = setup({ localUndoOpen: true });

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({
      status: 'rolled-back', reason: 'Local Undo canceled.', canceledModal: true
    });
    expect(cancelLocalUndo).toHaveBeenCalledTimes(1);
    expect(operate).not.toHaveBeenCalled();
  });

  it('steps through typing before the history of the drawing, and waits until the drawing has the text', async () => {
    const order: string[] = [];
    let steps = 1;
    const { gate, operate, recordCommand } = setup({
      text: {
        step: () => steps-- > 0,
        settle: async () => {
          order.push('settled');
        },
        isWriting: () => true
      }
    });
    operate.mockImplementation(async () => {
      order.push('sent');
      return { status: 'committed' as const };
    });

    // Two fingers undo typing where the drawing has nothing to undo.
    expect(gate.canTapHistory(2, false)).toBe(true);
    await expect(gate.operate({ id: 'history.undo' }, 'typing')).resolves.toMatchObject({ status: 'noop' });
    expect(order).toEqual([]);
    expect(recordCommand).not.toHaveBeenCalled();
    await gate.operate({ id: 'history.undo' }, 'undo');
    expect(order).toEqual(['settled', 'sent']);
  });

  it('cancels an active transform on undo, blocks redo, and allows view/export commands', async () => {
    const { gate, send, operate, cancelTransform } = setup({ transformActive: true });

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({
      status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true
    });
    expect(cancelTransform).toHaveBeenCalledTimes(1);
    expect(operate).not.toHaveBeenCalled();

    await expect(gate.operate({ id: 'history.redo' }, 'redo')).resolves.toMatchObject({
      status: 'refused', code: 'modal', reason: expect.stringContaining('transform')
    });
    expect(send).not.toHaveBeenCalled();

    const allowed = gate.edit({ type: 'png' });
    expect(allowed).toBeUndefined();
    expect(send).toHaveBeenCalledWith({ type: 'png' });
  });

  it('applies an open transform before another edit of the drawing, and sends the edit in the same turn without one', async () => {
    const order: string[] = [];
    let open = true;
    const { gate, operate } = setup({
      active: () => new Set<ActiveModal>(open ? ['transform'] : []),
      transform: {
        cancel: async () => ok(undefined),
        end: async () => {
          order.push('end');
          open = false;
          return ok(undefined);
        }
      }
    });
    operate.mockImplementation(async () => {
      order.push('operate');
      return { status: 'committed' };
    });
    const add = { id: 'layer.action', params: { type: 'add', id: 'new', name: 'New' } } as Parameters<typeof gate.operate>[0];

    await expect(gate.operate(add, 'add')).resolves.toEqual({ status: 'committed' });
    expect(order).toEqual(['end', 'operate']);
    void gate.operate(add, 'again');
    expect(order).toEqual(['end', 'operate', 'operate']);
  });

  it('posts Undo after a real transform controller finishes its queued Apply', async () => {
    const finishes = createModalFinishes();
    let completeApply!: (result: Result<unknown, PaintError>) => void;
    const applied = new Promise<Result<unknown, PaintError>>((resolve) => { completeApply = resolve; });
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockResolvedValueOnce(openPreview(1))
      .mockResolvedValueOnce(ok(undefined))
      .mockReturnValueOnce(applied);
    const { dispose, transform } = createRoot((dispose) => ({
      dispose,
      transform: createTransform({
        run, canStart: () => true, onError: vi.fn(), trackFinish: finishes.track,
        engineSession: () => engineSession, onReceipt: () => () => {}
      })
    }));

    try {
      const { gate, operate } = setup({
        active: () => new Set(transform.active() ? ['transform'] : []),
        transform: { cancel: transform.cancelAndWait, end: transform.end }, finishes
      });
      await transform.start();
      flush();
      expect(transform.active()).toBe(true);
      transform.rotate();
      const ending = transform.end();
      flush();
      expect(transform.active()).toBe(false);
      const undo = gate.operate({ id: 'history.undo' }, 'after-apply');
      await vi.waitFor(() => expect(run.mock.calls.map(([command]) => command.command)).toMatchObject([
        { phase: 'begin' }, { phase: 'update' }, { phase: 'end' }
      ]));
      expect(operate).not.toHaveBeenCalled();
      completeApply(ok(undefined));
      await ending;
      await expect(undo).resolves.toMatchObject({ status: 'committed' });
      expect(operate).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it('keeps a stroke that begins after a layer was let go while that is still being lifted', async () => {
    const finishes = createModalFinishes();
    let lifted!: (result: Result<unknown, PaintError>) => void;
    let applied!: (result: Result<unknown, PaintError>) => void;
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockReturnValueOnce(new Promise((resolve) => { lifted = resolve; }))
      .mockResolvedValueOnce(ok(undefined))
      .mockReturnValueOnce(new Promise((resolve) => { applied = resolve; }));
    const { dispose, transform } = createRoot((dispose) => ({
      dispose,
      transform: createTransform({
        run, canStart: () => true, onError: vi.fn(), trackFinish: finishes.track,
        engineSession: () => engineSession, onReceipt: () => () => {}
      })
    }));

    try {
      const { gate, send } = setup({
        active: () => new Set(transform.modalActive() ? ['transform'] : []),
        transform: { cancel: transform.cancelAndWait, end: transform.end }, finishes
      });
      const carried = transform.carry()!;
      carried.move({ x: 5, y: 0 });
      expect(transform.canvasAction.enabled({ pointerType: 'pen' })).toBe(true);
      const kept = carried.end(false);
      expect(transform.canvasAction.enabled({ pointerType: 'pen' })).toBe(false);
      const stroke = (['begin', 'samples', 'end'] as const).map((type) => ({ type }) as unknown as EditCommand);
      void gate.edit(stroke[0]!);
      lifted(openPreview(1));
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
      // The hand goes on while the engine puts the layer down.
      void gate.edit(stroke[1]!);
      void gate.edit(stroke[2]!);
      expect(send).not.toHaveBeenCalled();
      applied(ok(undefined));
      expect(await kept).toBe(true);
      await vi.waitFor(() => expect(send.mock.calls.flat()).toEqual(stroke));
      expect(run.mock.calls.at(-1)![0].command).toMatchObject({ phase: 'end' });
    } finally {
      dispose();
    }
  });

  it('blocks import during begin and makes Undo cancel the opening preview', async () => {
    const opening = Promise.withResolvers<ReturnType<typeof openPreview>>();
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockReturnValueOnce(opening.promise)
      .mockResolvedValueOnce(ok(undefined));
    const { dispose, overlay, gate, operate } = setupOverlays(run);
    try {
      const starting = overlay.transform.start('begin');
      expect(overlay.transform.modalActive()).toBe(true);
      const importDrawing = gate.operate({ id: 'file.import', params: { text: '{}' } }, 'import');
      const undo = gate.operate({ id: 'history.undo' }, 'undo');
      expect(overlay.transform.modalActive()).toBe(false);
      await expect(importDrawing).resolves.toMatchObject({ status: 'refused', code: 'modal' });
      expect(run).toHaveBeenCalledTimes(1);
      expect(operate).not.toHaveBeenCalled();

      opening.resolve(openPreview(3));
      await starting;
      await expect(undo).resolves.toMatchObject({ status: 'rolled-back', canceledModal: true });
      expect(run.mock.calls[1]?.[0]).toMatchObject({ command: { phase: 'cancel' }, requestId: 'undo', previewOpId: 3 });
      flush();
      expect(overlay.transform.active()).toBe(false);
      expect(overlay.transform.starting()).toBe(false);
      expect(operate).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('refuses a layer operation in the same turn as a selection edit begins', async () => {
    const pending = Promise.withResolvers<Result<unknown, PaintError>>();
    const { dispose, overlay, gate, operate } = setupOverlays(() => pending.promise);
    try {
      const selecting = overlay.selection.selectAll();
      expect(overlay.activeModals()).toEqual(new Set(['selectionEdit']));
      await expect(gate.operate({ id: 'layer.action', params: { type: 'add' } }, 'add'))
        .resolves.toMatchObject({ status: 'refused', code: 'modal' });
      expect(operate).not.toHaveBeenCalled();
      overlay.selection.receive({ type: 'selection', selection: summarizeSelection(emptySelection), hasClipboard: false });
      expect(overlay.activeModals()).toEqual(new Set());
      pending.resolve(ok(undefined));
      await selecting;
    } finally {
      dispose();
    }
  });

  it.each(['transform', 'localUndo'] as const)('posts history Undo if the opening %s preview is declined', async (tool) => {
    const opening = Promise.withResolvers<Result<unknown, PaintError>>();
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>().mockReturnValueOnce(opening.promise);
    const { dispose, overlay, gate, operate } = setupOverlays(run);
    try {
      if (tool === 'transform') {
        void overlay.transform.start('begin');
      } else {
        overlay.localUndo.update({ mode: 'tap' });
        overlay.localUndo.canvasAction.run({ x: 0, y: 0 }, { pressure: 1, altKey: false, shiftKey: false, samples: [] });
      }

      const undo = gate.operate({ id: 'history.undo' }, 'undo');
      await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
      expect(operate).not.toHaveBeenCalled();
      opening.resolve(tool === 'transform' ? err(engineError('failed', 'Preview failed.')) : ok(undefined));
      await expect(undo).resolves.toEqual({ status: 'committed' });
      expect(run).toHaveBeenCalledOnce();
      expect(operate).toHaveBeenCalledExactlyOnceWith({
        type: 'operation', operation: { id: 'history.undo' }, requestId: 'undo'
      });
      expect(overlay.activeModals()).toEqual(new Set());
    } finally {
      dispose();
    }
  });

  it('cancels an opening Local Undo preview when the mark succeeds', async () => {
    const opening = Promise.withResolvers<ReturnType<typeof openPreview>>();
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockReturnValueOnce(opening.promise)
      .mockResolvedValueOnce(ok(undefined));
    const { dispose, overlay, gate, operate } = setupOverlays(run);
    try {
      overlay.localUndo.update({ mode: 'tap' });
      overlay.localUndo.canvasAction.run({ x: 0, y: 0 }, { pressure: 1, altKey: false, shiftKey: false, samples: [] });
      const undo = gate.operate({ id: 'history.undo' }, 'undo');
      opening.resolve(openPreview(3));
      await expect(undo).resolves.toMatchObject({ status: 'rolled-back', canceledModal: true });
      expect(run.mock.calls[1]?.[0]).toMatchObject({ command: { type: 'cancel' }, requestId: 'undo', previewOpId: 3 });
      expect(operate).not.toHaveBeenCalled();
      expect(overlay.activeModals()).toEqual(new Set());
    } finally {
      dispose();
    }
  });

  it('does not post a history Undo after the engine reports that cancel changed nothing', async () => {
    const settlement = { status: 'noop', reason: 'The preview already closed.' } as const;
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockResolvedValueOnce(openPreview(3))
      .mockResolvedValueOnce(Object.assign(ok(undefined), { settlement }));
    const { dispose, overlay, gate, operate } = setupOverlays(run);
    try {
      await overlay.transform.start();
      await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual(settlement);
      expect(run.mock.calls[1]?.[0]).toMatchObject({ command: { phase: 'cancel' }, requestId: 'undo', previewOpId: 3 });
      expect(operate).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('does not send the fallback Undo to a replacement engine', async () => {
    const opening = Promise.withResolvers<ReturnType<typeof openPreview>>();
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>().mockReturnValueOnce(opening.promise);
    const { dispose, overlay, gate, operate, replaceEngine } = setupOverlays(run);
    try {
      const starting = overlay.transform.start('begin');
      const undo = gate.operate({ id: 'history.undo' }, 'undo');
      replaceEngine({ mode: 'main' });
      flush();
      opening.resolve(openPreview(3));
      await starting;
      await expect(undo).resolves.toMatchObject({ status: 'noop' });
      expect(operate).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('drops a begin reply that arrives after the worker rolled back the preview and closes on replacement', async () => {
    const opening = Promise.withResolvers<ReturnType<typeof openPreview>>();
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockImplementationOnce((_command, accepted) => {
        accepted?.(3);
        return opening.promise;
      })
      .mockResolvedValueOnce(openPreview(4));
    const { dispose, overlay, receipt, replaceEngine } = setupOverlays(run);
    try {
      const starting = overlay.transform.start('begin');
      receipt({ kind: 'edit', opId: 3, revision: 0, status: 'rolled-back', dirtyLayers: [] });
      opening.resolve(openPreview(3));
      await expect(starting).resolves.toBeUndefined();
      flush();
      expect(overlay.transform.starting()).toBe(false);
      expect(overlay.transform.active()).toBe(false);

      await overlay.transform.start();
      flush();
      expect(overlay.transform.active()).toBe(true);
      overlay.transform.rotate();
      replaceEngine({ mode: 'main' });
      flush();
      await expect(overlay.transform.end()).resolves.toBeUndefined();
      expect(overlay.transform.active()).toBe(false);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  it('applies the Transform before a pixel edit and captures the revision after Apply', async () => {
    const applying = Promise.withResolvers<Result<unknown, PaintError>>();
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockResolvedValueOnce(openPreview(3))
      .mockReturnValueOnce(applying.promise);
    const { dispose, overlay, gate, operate, document, publishState } = setupOverlays(run);
    try {
      overlay.selection.receive({ type: 'selection', selection: summarizeSelection({ ...emptySelection, outside: 255 }), hasClipboard: false });
      await overlay.transform.start();
      const cut = gate.selectionAction('cut', 'after-apply');
      expect(operate).not.toHaveBeenCalled();
      expect(overlay.canStartEdit()).toBe(false);
      document.changeLayer({ type: 'add' });
      publishState(document.state());
      applying.resolve(ok(undefined));
      await expect(cut).resolves.toEqual({ status: 'committed' });
      expect(operate).toHaveBeenCalledExactlyOnceWith({
        type: 'operation', requestId: 'after-apply', operation: {
          id: 'selection.pixels', params: { action: 'cut', layerId: document.activeId, layerRevision: document.layerRevision }
        }
      });
    } finally {
      dispose();
    }
  });

  it('applies the preview after an update request throws', async () => {
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockResolvedValueOnce(openPreview(3))
      .mockRejectedValueOnce(new Error('Update failed.'))
      .mockResolvedValueOnce(ok(undefined));
    const { dispose, overlay } = setupOverlays(run);
    try {
      await overlay.transform.start();
      overlay.transform.rotate();
      await expect(overlay.transform.end()).resolves.toMatchObject({ value: undefined });
      expect(run.mock.calls[2]?.[0]).toMatchObject({ command: { phase: 'end' }, previewOpId: 3 });
    } finally {
      dispose();
    }
  });

  it('blocks disallowed edits while selection is busy and cancels selection gesture on recover', async () => {
    const busy = setup({ selectionBusy: true });
    await expect(busy.gate.operate({ id: 'history.undo' }, 'undo')).resolves.toMatchObject({ status: 'refused', code: 'modal' });
    expect(busy.operate).not.toHaveBeenCalled();

    const idle = setup({ selectionBusy: false });
    idle.gate.edit({ type: 'recover' });
    expect(idle.cancelSelection).toHaveBeenCalledTimes(1);
    expect(idle.send).toHaveBeenCalledWith({ type: 'recover' });
  });

  it('allows a correlated import to cancel a selection gesture and refuses it during a transform', async () => {
    const { gate, operate, cancelSelection } = setup();
    const blob = new Blob(['test']);

    const operation = { id: 'file.import', params: { file: blob } } as const;
    await expect(gate.operate(operation, 'open')).resolves.toMatchObject({ status: 'committed' });
    expect(cancelSelection).toHaveBeenCalledTimes(1);
    expect(operate).toHaveBeenCalledWith({ type: 'operation', operation, requestId: 'open' });

    const blocked = setup({ transformActive: true });
    await expect(blocked.gate.operate(operation, 'blocked')).resolves.toMatchObject({ status: 'refused', code: 'modal' });
    expect(blocked.operate).not.toHaveBeenCalled();
  });
});

const engineSession = { mode: 'main' } as const;

function openPreview(previewOpId: number) {
  return Object.assign(ok({ bounds: { left: 0, top: 0, right: 1, bottom: 1 } }), { previewOpId });
}

function setupOverlays(run: Parameters<typeof createTransform>[0]['run']) {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const document = createDocument();
  const [session, replaceEngine] = createSignal(engineSession);
  const [state, publishState] = createSignal(document.state());
  const listeners = new Set<(receipt: EditReceipt) => void>();
  const { dispose, overlay } = createRoot((dispose) => ({
    dispose,
    overlay: createSessionOverlays({
      engine: {
        send: vi.fn(), runEdit: run, state, canEdit: () => true, switchingContents: createSignal<undefined>()[0], opening: () => false, isDrawing: () => false,
        session,
        onReceipt(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        }
      },
      camera: { camera: defaultCamera, current: defaultCamera },
      cursor: () => undefined, size: () => ({ width: 64, height: 64 }),
      tool: () => 'brush', areaAt: () => ({ left: 0, top: 0, width: 64, height: 64 }), onError: vi.fn()
    })
  }));
  const { gate, operate } = setup({
    selection: overlay.selection,
    transform: { cancel: overlay.transform.cancelAndWait, end: overlay.transform.end },
    localUndo: { cancel: overlay.localUndo.cancelAndWait },
    session,
    active: overlay.activeModals,
    finishes: overlay.finishes
  });
  return {
    dispose, overlay, gate, operate, document, publishState, replaceEngine,
    receipt(event: EditReceipt) {
      for (const listener of listeners) {
        listener(event);
      }
    }
  };
}
