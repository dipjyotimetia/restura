'use client';

import { type GraphQLHttpMethod, getRefusalReason } from '@/features/graphql/lib/graphqlHttp';
import { cn } from '@/lib/shared/utils';

interface GraphQLMethodToggleProps {
  method: GraphQLHttpMethod;
  isSubscription: boolean;
  /** The current document — used to flag a GET that would be refused. */
  query: string;
  /** The selected operation (operation picker), as Send will run it. */
  operationName?: string | null;
  onChange: (method: GraphQLHttpMethod) => void;
}

/**
 * URL-bar method chip for GraphQL. Click to switch between POST (JSON body)
 * and GET (query params, queries only; GraphQL-over-HTTP). Subscriptions have
 * no HTTP method to choose, so they show none.
 */
export function GraphQLMethodToggle({
  method,
  isSubscription,
  query,
  operationName,
  onChange,
}: GraphQLMethodToggleProps) {
  if (isSubscription) return null;
  // Same operation as Send runs: the picker's selection.
  const refusal = method === 'GET' ? getRefusalReason(query, operationName) : null;
  const next: GraphQLHttpMethod = method === 'GET' ? 'POST' : 'GET';
  return (
    <button
      type="button"
      onClick={() => onChange(next)}
      aria-label={`GraphQL HTTP method: ${method}. Switch to ${next}`}
      title={
        refusal ??
        (method === 'GET'
          ? 'GET sends the query in the URL (queries only). Click for POST.'
          : 'POST sends a JSON body. Click for GET (queries only).')
      }
      className={cn(
        'inline-flex h-7 shrink-0 items-center justify-center rounded-sp-btn px-3 font-mono text-sp-12 font-bold transition-colors',
        refusal
          ? 'bg-destructive/15 text-destructive'
          : method === 'GET'
            ? 'bg-method-get/15 text-method-get hover:bg-method-get/20'
            : 'bg-method-post/15 text-method-post hover:bg-method-post/20'
      )}
    >
      {method}
    </button>
  );
}
