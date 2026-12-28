import {
  buildSchema,
  type DocumentNode,
  type GraphQLResolveInfo,
  Kind,
  type SelectionSetNode,
} from 'graphql';
import type { Context } from 'hono';
import { answerGraphQL } from '../../e2e/mocks/graphqlHttp';
import type { EchoEnv } from '../index';
import { readTextCapped } from '../limits';

// A real, executable schema (graphql-js) — introspection comes for free and
// queries are actually parsed/validated/executed instead of echoed blindly.
const SDL = /* GraphQL */ `
  type Query {
    echo(message: String!): EchoResult
  }

  type Mutation {
    echo(input: EchoInput!): EchoResult
  }

  input EchoInput {
    message: String!
  }

  type EchoResult {
    message: String!
    operation: String!
    query: String!
    variables: String
    timestamp: String!
  }
`;

// Built lazily on first request rather than at module load. The Cloudflare
// runtime forbids certain operations in global scope during startup
// validation, and buildSchema() trips that check — so defer it into the
// request handler where a worker handler context is active.
let schema: ReturnType<typeof buildSchema> | undefined;
function getSchema(): ReturnType<typeof buildSchema> {
  schema ??= buildSchema(SDL);
  return schema;
}

interface EchoContext {
  rawQuery: string;
  variables: unknown;
}

const rootValue = {
  echo: (
    args: { message?: string; input?: { message: string } },
    ctx: EchoContext,
    info: GraphQLResolveInfo
  ) => ({
    message: args.message ?? args.input?.message ?? '',
    operation: info.operation.operation,
    query: ctx.rawQuery,
    variables: ctx.variables == null ? null : JSON.stringify(ctx.variables),
    timestamp: new Date().toISOString(),
  }),
};

const MAX_BODY_BYTES = 65_536;
/** The standard introspection query has about 200 tokens. */
const MAX_TOKENS = 1_000;
const MAX_REPLY_CHARS = 1_000_000;
/** Fields that repeat what the caller sent. Any other leaf is short. */
const ECHOED_FIELDS = new Set(['message', 'query', 'variables']);
const LEAF_CHARS = 50;

/**
 * Refuse a document whose reply would be far larger than itself. Aliases ask for
 * the same field many times, and fragments multiply that, so the size is worked
 * out from the document before anything runs. It is an upper estimate.
 *
 * Call it with a valid document only: validation rules out fragment cycles, and
 * limits how deep introspection nests. Without aliases that bounds its reply.
 */
export function refuseLargeReply(document: DocumentNode, sentChars: number): string | null {
  const fragments = new Map<string, SelectionSetNode>();
  for (const node of document.definitions) {
    if (node.kind === Kind.FRAGMENT_DEFINITION) fragments.set(node.name.value, node.selectionSet);
  }
  let aliasedIntrospection = false;

  // Each fragment is worked out once for each mode, so shared fragments stay cheap.
  const known = new Map<string, number>();
  const fragmentSize = (name: string, introspection: boolean): number => {
    const key = `${introspection}:${name}`;
    let size = known.get(key);
    if (size === undefined) {
      const selectionSet = fragments.get(name);
      size = selectionSet ? replySize(selectionSet, introspection) : 0;
      known.set(key, size);
    }
    return size;
  };
  const replySize = (selectionSet: SelectionSetNode, introspection: boolean): number => {
    let size = 0;
    for (const node of selectionSet.selections) {
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        size += fragmentSize(node.name.value, introspection);
      } else if (node.kind === Kind.INLINE_FRAGMENT) {
        size += replySize(node.selectionSet, introspection);
      } else {
        const name = node.name.value;
        const isIntrospection = introspection || name === '__schema' || name === '__type';
        if (isIntrospection && node.alias) aliasedIntrospection = true;
        size += (node.alias ?? node.name).value.length;
        if (node.selectionSet) size += replySize(node.selectionSet, isIntrospection);
        else size += ECHOED_FIELDS.has(name) ? sentChars : LEAF_CHARS;
      }
    }
    return size;
  };

  const sizes = document.definitions.map((node) =>
    node.kind === Kind.OPERATION_DEFINITION ? replySize(node.selectionSet, false) : 0
  );
  if (aliasedIntrospection) return 'Aliases are not allowed in introspection on this server';
  return Math.max(...sizes) > MAX_REPLY_CHARS ? 'The reply to this query would be too large' : null;
}

export async function graphqlEcho(c: Context<{ Bindings: EchoEnv }>): Promise<Response> {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  const text = c.req.method === 'POST' ? await readTextCapped(c.req.raw, MAX_BODY_BYTES) : '';
  if (text === null) {
    return c.json({ errors: [{ message: 'Request body too large' }] }, 413);
  }
  const reply = await answerGraphQL(
    {
      method: c.req.method,
      url: new URL(c.req.url),
      header: (name) => c.req.header(name),
      body: text,
    },
    {
      schema: getSchema(),
      rootValue,
      maxTokens: MAX_TOKENS,
      refuseDocument: refuseLargeReply,
      maxReplyChars: MAX_REPLY_CHARS,
      contextValue: (rawQuery, variables): EchoContext => ({
        rawQuery,
        variables: variables ?? null,
      }),
    }
  );
  return new Response(reply.body, reply);
}
