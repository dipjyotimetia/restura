/**
 * Protocol-agnostic string variable substitution.
 *
 * Primitive used by every ProtocolModule.injectVariables implementation
 * and by the DAG executor wherever a {{var}} reference might appear in a
 * non-request context (e.g. forEach collectionExpression, setVariable
 * valueExpression).
 *
 * Tokens are read with the shared `{{name}}` grammar, so `{{ host }}` resolves
 * here as it does in the HTTP executor and the CLI. `{{$guid}}` and the other
 * generated values come last, over the substituted text, as everywhere else.
 */

import { applyDynamicVariables } from '@shared/variables/dynamic';
import { expandVariablesInOrder } from '@shared/variables/resolver';
import { resolveMapText } from '@/lib/shared/resolveRequestScope';

export function injectString(
  text: string,
  variables: Record<string, string>,
  /** Names that resolve only where they are written. A token through a value throws. */
  secretNames?: readonly string[]
): string {
  if (!text) return text;
  if (secretNames?.length) {
    return resolveMapText(text, variables, secretNames, (rest, map) => injectString(rest, map));
  }
  return applyDynamicVariables(expandVariablesInOrder(text, Object.entries(variables)));
}
