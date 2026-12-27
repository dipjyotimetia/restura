import { buildSchema, type GraphQLResolveInfo } from 'graphql';
import type { Context } from 'hono';
import { answerGraphQL } from '../../e2e/mocks/graphqlHttp';
import type { EchoEnv } from '../index';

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

const MAX_BODY_CHARS = 65_536;

export async function graphqlEcho(c: Context<{ Bindings: EchoEnv }>): Promise<Response> {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  const text = c.req.method === 'POST' ? await c.req.text() : '';
  if (text.length > MAX_BODY_CHARS) {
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
      contextValue: (rawQuery, variables): EchoContext => ({
        rawQuery,
        variables: variables ?? null,
      }),
    }
  );
  return new Response(reply.body, reply);
}
