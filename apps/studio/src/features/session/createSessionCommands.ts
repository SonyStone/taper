import { documentOperations, isFileOperation } from '@taperpaint/core/operations/document';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import type { Accessor } from 'solid-js';
import { brushError, engineError } from '../../shared/errors';
import type { createBrushTools, PaintTool } from '../brush';
import {
  createOperatorDispatcher, createOperatorRegistry, createPaintOperators, createPaintShortcuts,
  paintKeymap, type PaintOperatorSession, type ShortcutBinding
} from '../operators';
import { createPaintProperties } from '../properties';
import { createToolLoan } from '../tool-loan';
import type { DeviceGuards } from './createDeviceGuards';
import type { EditGate } from './createEditGate';
import { commandSource, type SessionErrors } from './createSessionErrors';

/** Binds the property registry, guarded operator dispatcher and variant shortcuts to one open drawing. */
export function createSessionCommands({ context, stage, guards, errors }: {
  context: PaintOperatorSession & Pick<EditGate, 'active'> & {
    tools: Pick<ReturnType<typeof createBrushTools>, 'preset' | 'paintsClear'>;
    tool: Accessor<PaintTool>;
  };
  stage: Accessor<HTMLElement | undefined>;
  guards: Pick<DeviceGuards, 'nativeShell' | 'setPageBack'>;
  errors: Pick<SessionErrors, 'report' | 'clear' | 'attribute'>;
}) {
  const properties = createPaintProperties(context, context.engine);
  const operators = createOperatorDispatcher(context, createOperatorRegistry(createPaintOperators()), {
    activeModals: context.active,
    cancelSelectionGesture: context.selection.cancel,
    onError: (cause) => errors.report(engineError('failed', errorMessage(cause), cause))
  });
  operators.observe(({ id, params, source, outcome }) => {
    if (outcome.status === 'committed') {
      errors.clear(commandSource(id, params));
    } else if (outcome.status !== 'noop') {
      errors.attribute(outcome.reason, commandSource(id, params));
    }

    if (isFileOperation(id) && outcome.status === 'rolled-back') {
      errors.report(engineError('failed', outcome.reason), commandSource(id, params));
    }

    if (id === 'brush.importFile' && outcome.status === 'committed' &&
      isBrushImportReport(outcome.value) && outcome.value.rejected.length) {
      errors.report(brushError('invalid-preset', outcome.value.rejected.join('\n')), commandSource(id, params));
    }

    if (source === 'part' && outcome.status === 'refused' && outcome.code === 'missing-target') {
      errors.report(engineError('failed', outcome.reason), commandSource(id, params));
    }
  });

  const loan = createToolLoan({
    stage,
    tool: context.tool,
    preset: context.tools.preset,
    paintsClear: context.tools.paintsClear,
    unfinished: context.selection.drawing,
    dispatch: (operator, params) => operators.dispatch(operator, params, { source: 'session' })
  });

  return {
    /** Live scalar and keyed properties shared by the variant and debug tools. */
    properties,
    /** Registry and dispatcher shared by shortcuts, UI hosts and debug tools. */
    operators,
    createShortcuts,
    /** Lends the tool chosen next for as long as its control is held; see {@link createToolLoan}. */
    borrowTool: loan.borrow,
    undo: () => operators.dispatch(documentOperations.undo.id, undefined, { source: 'session' }),
    redo: () => operators.dispatch(documentOperations.redo.id, undefined, { source: 'session' })
  };

  /**
   * Installs shortcuts and handles browser and native Back for the calling variant. Its own `keys` come after the shared
   * ones.
   */
  function createShortcuts(variant: {
    closePanel: () => boolean;
    openMenu?: () => void;
    keys?: readonly ShortcutBinding[];
  }) {
    const back = () => {
      if (variant.closePanel()) {
        return true;
      }

      variant.openMenu?.();
      return variant.openMenu !== undefined;
    };
    guards.nativeShell.onBack(back);
    guards.setPageBack(back);
    createPaintShortcuts({ closePanel: variant.closePanel, operators, borrowTool: loan.borrow, keymap: [...paintKeymap, ...(variant.keys ?? [])] });
  }
}

function isBrushImportReport(value: unknown): value is { rejected: string[] } {
  return typeof value === 'object' && value !== null && 'rejected' in value &&
    Array.isArray(value.rejected) && value.rejected.every((message) => typeof message === 'string');
}
