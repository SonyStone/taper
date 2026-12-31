import type { z } from 'zod';
import { defineOperator, type AnyOperator, type OperatorDefinition } from './defineOperator';

/**
 * Defines the commands of one controller next to it. `ownerOf` finds the controller in what a host offers; where a host
 * is without it, such as the catalogue of parts, the commands are not available, and nobody has to stand in for it.
 */
export function defineOperatorsOf<Context, Owner>(
  ownerOf: (context: Context) => Owner | undefined,
  define: (operator: DefineOwnedOperator<Context, Owner>) => readonly AnyOperator<Context>[]
): readonly AnyOperator<Context>[] {
  return define((definition) => defineOperator({
    ...definition,
    when(context: Context, params) {
      const owner = ownerOf(context);
      return owner !== undefined && (definition.when?.(owner, params, context) ?? true);
    },
    run: (context: Context, params) => definition.run(ownerOf(context)!, params, context)
  }));
}

/** Like `defineOperator`, with `when` and `run` receiving the controller first and what else the host offers last. */
export type DefineOwnedOperator<Context, Owner> = <Schema extends z.ZodType | undefined = undefined>(
  definition: Omit<OperatorDefinition<Context, Schema>, 'when' | 'run'> & {
    when?: (owner: Owner, params: Parameters<OperatorDefinition<Context, Schema>['run']>[1] | undefined, context: Context) => boolean;
    run: (owner: Owner, params: Parameters<OperatorDefinition<Context, Schema>['run']>[1], context: Context) => unknown;
  }
) => AnyOperator<Context>;
