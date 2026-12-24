import {
  type GraphQLOperationInfo,
  type GraphQLOperationType,
  graphQLOperationAtOffset,
  listGraphQLOperations,
  selectGraphQLOperation,
} from '@shared/graphql/operations';
import type { RequestBody } from '@/types';
import { scopeVariablesToOperation } from './queryParser';

export type { GraphQLOperationInfo, GraphQLOperationType };

/**
 * Everything the GraphQL builder needs to know about the operation it will
 * run (#903): the document's operations (AST), the selected one (the request's
 * persisted `graphqlOperationName`, default: the first), and the transport its
 * type implies — subscriptions go over graphql-ws, the rest over HTTP POST.
 */
export interface GraphQLOperationState {
  operations: GraphQLOperationInfo[];
  selected: GraphQLOperationInfo | undefined;
  operationType: GraphQLOperationType | null;
  /** `operationName` to put on the wire; null for anonymous operations. */
  operationName: string | null;
  isSubscription: boolean;
}

export function resolveGraphQLOperationState(
  query: string,
  storedOperationName: string | null | undefined
): GraphQLOperationState {
  const { operations } = listGraphQLOperations(query);
  const selected = selectGraphQLOperation(operations, storedOperationName);
  return {
    operations,
    selected,
    operationType: selected?.type ?? null,
    operationName: selected?.name ?? null,
    isSubscription: selected?.type === 'subscription',
  };
}

/**
 * Select `operation` on a request body: persist its name and re-scope the
 * variables JSON to its variable definitions (values the user already typed
 * for shared names are kept). Returns the next body and variables text.
 */
export function applyOperationSelection(
  body: RequestBody,
  operation: GraphQLOperationInfo,
  variablesText: string
): { body: RequestBody; variables: string } {
  // A document that doesn't parse has unknown variable definitions: keep the
  // user's JSON rather than scoping it to an empty list.
  const variables =
    (operation.variablesKnown
      ? scopeVariablesToOperation(variablesText, operation.variables)
      : null) ?? variablesText;
  const { graphqlOperationName: _previous, ...rest } = body;
  return {
    body: {
      ...rest,
      ...(operation.name ? { graphqlOperationName: operation.name } : {}),
      graphqlVariables: variables,
    },
    variables,
  };
}

/** Where the selected operation sits, kept while its name is missing from the document. */
export interface OperationAnchor {
  tabId: string | undefined;
  index: number;
}

/**
 * `body` with `query` as its document. The selection is stored by name, so
 * renaming the selected operation would drop it; while the number of operations
 * is the same, the one at the selected position takes the selection along.
 * A half-typed name that is empty or taken by another operation is not stored:
 * `anchor` remembers the position until the name is usable.
 */
export function applyQueryEdit(
  body: RequestBody,
  query: string,
  anchor: OperationAnchor
): { body: RequestBody; anchor: OperationAnchor } {
  const next = { ...body, raw: query };
  const stored = body.graphqlOperationName;
  if (!stored) return { body: next, anchor };
  const before = listGraphQLOperations(body.raw ?? '').operations;
  const found = before.findIndex((o) => o.name === stored);
  const at = found === -1 ? anchor : { ...anchor, index: found };
  const after = listGraphQLOperations(query).operations;
  if (after.some((o) => o.name === stored) || after.length !== before.length) {
    return { body: next, anchor: at };
  }
  const renamed = after[at.index]?.name;
  if (!renamed || after.filter((o) => o.name === renamed).length > 1) {
    return { body: next, anchor: at };
  }
  return { body: { ...next, graphqlOperationName: renamed }, anchor: at };
}

/** Cmd+Enter target: the operation under the cursor, else the selected one. */
export function operationForRun(
  state: GraphQLOperationState,
  cursorOffset?: number
): GraphQLOperationInfo | undefined {
  const atCursor =
    cursorOffset === undefined
      ? undefined
      : graphQLOperationAtOffset(state.operations, cursorOffset);
  return atCursor ?? state.selected;
}

/** Same operation in the same document (identity-free: the parse cache is shared). */
export function isSameOperation(
  a: GraphQLOperationInfo | undefined,
  b: GraphQLOperationInfo | undefined
): boolean {
  return !!a && !!b && a.start === b.start && a.name === b.name && a.type === b.type;
}

export function runButtonLabel(type: GraphQLOperationType | null): string {
  if (type === 'subscription') return 'Subscribe';
  return type === 'mutation' ? 'Run mutation' : 'Run query';
}

export function operationChipLabel(operation: GraphQLOperationInfo): string {
  return operation.name ?? `Anonymous ${operation.type}`;
}
