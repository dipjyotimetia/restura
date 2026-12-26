/** Small GraphQLRequestBuilder actions (split out of the component for the size cap). */

import { injectJsonText } from '@shared/graphql/inject';
import { parseJsonLossless } from '@shared/graphql/lossless-json';
import { toast } from 'sonner';
import { formatQuery, hasComments } from './formatter';
import { exportSchemaToSDL } from './introspection';
import { createSubscriptionTextResolver } from './subscriptionAuth';

type GQLSchema = Parameters<typeof exportSchemaToSDL>[0];

/**
 * Resolve {{vars}} in a subscription's query and variables the way the HTTP
 * path does (variables JSON-safely, so a quote in a value can't break the
 * document). Throws on invalid variables JSON or a refused secret token.
 */
export function resolveSubscriptionPayload(
  query: string,
  variablesText: string
): { query: string; variables: Record<string, unknown> } {
  const resolveText = createSubscriptionTextResolver();
  return {
    query: resolveText(query),
    variables: parseJsonLossless(
      injectJsonText(variablesText || '{}', resolveText) || '{}'
    ) as Record<string, unknown>,
  };
}

/** The formatted query, or null when there is nothing to do (empty, or `#` comments formatting would delete). */
export function prettifyQuery(query: string): string | null {
  if (!query.trim()) return null;
  if (hasComments(query)) {
    toast.info('Query not formatted', {
      description: 'The query has # comments, which formatting would delete.',
    });
    return null;
  }
  return formatQuery(query);
}

export function downloadSchemaSDL(schema: GQLSchema | null | undefined): void {
  if (!schema) {
    toast.error('No schema loaded');
    return;
  }
  const blob = new Blob([exportSchemaToSDL(schema)], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'schema.graphql';
  a.click();
  URL.revokeObjectURL(a.href);
}
