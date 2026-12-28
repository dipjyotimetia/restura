// @vitest-environment node
import { getIntrospectionQuery } from 'graphql';
import { describe, expect, it } from 'vitest';
import app from '../index';

interface IntrospectionResponse {
  data: {
    __schema: {
      queryType: { name: string };
      types: Array<{ name: string }>;
    };
  };
}

interface EchoResponse {
  data: {
    echo: {
      message: string;
      operation: string;
      query: string;
      variables: string | null;
      timestamp: string;
    };
  };
}

interface ErrorResponse {
  errors: Array<{ message: string }>;
  data?: unknown;
}

async function gql(body: unknown): Promise<Response> {
  return await app.request('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('graphqlEcho handler', () => {
  it('OPTIONS /graphql → 204', async () => {
    const res = await app.request('http://localhost/graphql', {
      method: 'OPTIONS',
    });
    expect(res.status).toBe(204);
  });

  it('Non-JSON content-type → 415 with error message', async () => {
    const res = await app.request('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{ "query": "{ echo { operation } }" }',
    });
    expect(res.status).toBe(415);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toBe('Content-Type must be application/json');
  });

  it('Invalid JSON body → 400 with error message', async () => {
    const res = await app.request('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not valid json',
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toBe('Invalid JSON body');
  });

  it('Missing query field → 422', async () => {
    const res = await gql({ variables: { x: 1 } });
    expect(res.status).toBe(422);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toBe('query field is required');
  });

  it('Introspection query → real schema with Query and EchoResult types', async () => {
    const res = await gql({ query: '{ __schema { queryType { name } types { name } } }' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as IntrospectionResponse;
    expect(json.data.__schema.queryType.name).toBe('Query');
    const typeNames = json.data.__schema.types.map((t) => t.name);
    expect(typeNames).toContain('EchoResult');
    expect(typeNames).toContain('EchoInput');
    expect(typeNames).toContain('Mutation');
  });

  it('Query executes for real and echoes the message', async () => {
    const res = await gql({
      query: '{ echo(message: "hi") { message operation query timestamp } }',
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as EchoResponse;
    expect(json.data.echo.message).toBe('hi');
    expect(json.data.echo.operation).toBe('query');
    expect(json.data.echo.query).toContain('echo(message: "hi")');
    expect(json.data.echo.timestamp).toBeTruthy();
  });

  it('Variables are applied and echoed back as JSON', async () => {
    const res = await gql({
      query: 'query Echo($m: String!) { echo(message: $m) { message variables } }',
      variables: { m: 'from-vars' },
      operationName: 'Echo',
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as EchoResponse;
    expect(json.data.echo.message).toBe('from-vars');
    expect(JSON.parse(json.data.echo.variables ?? '{}')).toEqual({ m: 'from-vars' });
  });

  it('Mutation → operation field is mutation', async () => {
    const res = await gql({
      query: 'mutation CreateEcho { echo(input: { message: "hi" }) { message operation } }',
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as EchoResponse;
    expect(json.data.echo.operation).toBe('mutation');
    expect(json.data.echo.message).toBe('hi');
  });

  it('Unknown field → 422 with validation errors and no fabricated data', async () => {
    const res = await gql({ query: '{ nope }' });
    expect(res.status).toBe(422);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toMatch(/Cannot query field "nope"/);
    expect(json.data).toBeUndefined();
  });

  it('Missing required argument → 422 with validation errors', async () => {
    const res = await gql({ query: '{ echo { message } }' });
    expect(res.status).toBe(422);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors.length).toBeGreaterThan(0);
    // graphql v16 phrased this as `Argument "message" of required type ...`;
    // graphql v17 phrases it as `Argument "Query.echo(message:)" ... is required`.
    expect(json.errors[0]?.message).toMatch(/argument.*message.*required/i);
  });

  it('Syntax error → 400 with parse errors', async () => {
    const res = await gql({ query: '{ echo(message: }' });
    expect(res.status).toBe(400);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toMatch(/Syntax Error/);
  });
});

describe('graphqlEcho handler — GraphQL-over-HTTP GET', () => {
  it('executes a query from URL params with variables and operationName', async () => {
    const params = new URLSearchParams({
      query: 'query Echo($m: String!) { echo(message: $m) { message operation variables } }',
      variables: JSON.stringify({ m: 'via-get' }),
      operationName: 'Echo',
    });
    const res = await app.request(`http://localhost/graphql?${params.toString()}`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as EchoResponse;
    expect(json.data.echo.message).toBe('via-get');
    expect(json.data.echo.operation).toBe('query');
    expect(JSON.parse(json.data.echo.variables ?? '{}')).toEqual({ m: 'via-get' });
  });

  it('GET without a query → 422', async () => {
    const res = await app.request('http://localhost/graphql');
    expect(res.status).toBe(422);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toBe('query field is required');
  });

  it('GET with malformed variables JSON → 400', async () => {
    const res = await app.request(
      'http://localhost/graphql?query=%7B__typename%7D&variables=%7Bnope'
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toBe('Invalid JSON in variables');
  });

  it('GET refuses a mutation (405)', async () => {
    const params = new URLSearchParams({
      query: 'mutation { echo(input: { message: "x" }) { message } }',
    });
    const res = await app.request(`http://localhost/graphql?${params.toString()}`);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('GET refuses a mutation hidden behind a leading comment', async () => {
    const params = new URLSearchParams({
      query: '# c\nmutation { echo(input: { message: "x" }) { message } }',
    });
    const res = await app.request(`http://localhost/graphql?${params.toString()}`);
    expect(res.status).toBe(405);
  });

  it('GET refuses a multi-operation document whose operationName selects the mutation', async () => {
    const document =
      'query Q { echo(message: "q") { message } } mutation M { echo(input: { message: "m" }) { message } }';
    const refused = await app.request(
      `http://localhost/graphql?${new URLSearchParams({ query: document, operationName: 'M' })}`
    );
    expect(refused.status).toBe(405);
    const allowed = await app.request(
      `http://localhost/graphql?${new URLSearchParams({ query: document, operationName: 'Q' })}`
    );
    expect(allowed.status).toBe(200);
    expect(((await allowed.json()) as EchoResponse).data.echo.message).toBe('q');
  });

  it('GET with a syntax error reports it as a GraphQL error, not a 405', async () => {
    const res = await app.request(
      `http://localhost/graphql?${new URLSearchParams({ query: '{ echo(' })}`
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as ErrorResponse).errors[0]?.message).toContain('Syntax Error');
  });
});

describe('graphqlEcho handler — media types', () => {
  const ask = (accept?: string, query = '{ __typename }') =>
    app.request('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(accept ? { accept } : {}) },
      body: JSON.stringify({ query }),
    });

  it.each([
    [undefined, 'application/graphql-response+json'],
    ['*/*', 'application/graphql-response+json'],
    [
      'application/graphql-response+json, application/json;q=0.9',
      'application/graphql-response+json',
    ],
    ['application/json, application/graphql-response+json;q=0.5', 'application/json'],
    ['application/json', 'application/json'],
  ])('Accept %s → %s', async (accept, expected) => {
    const res = await ask(accept);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(`${expected}; charset=utf-8`);
  });

  it('marks a request error with the GraphQL media type even for a JSON-only client', async () => {
    const res = await ask('application/json', '{ nope }');
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toContain('application/graphql-response+json');
  });

  it('Accept text/html → 406', async () => {
    expect((await ask('text/html')).status).toBe(406);
  });

  it('PUT → 405 with Allow', async () => {
    const res = await app.request('http://localhost/graphql', { method: 'PUT' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, POST');
  });

  it.each([
    [{ query: '{ __typename }', variables: [7] }, /variables must be an object/],
    [{ query: '{ __typename }', extensions: [7] }, /extensions must be an object/],
    [{ query: 'query A { __typename } query B { __typename }' }, /operation/i],
    [{ query: 'query Q($m: String!) { echo(message: $m) { message } }' }, /\$m/],
  ])('%j → 422', async (body, message) => {
    const res = await gql(body);
    expect(res.status).toBe(422);
    expect(((await res.json()) as ErrorResponse).errors[0]?.message).toMatch(message);
  });
});

describe('graphqlEcho handler — limits', () => {
  const aliases = (count: number, field: string) =>
    Array.from({ length: count }, (_, n) => `a${n}: ${field}`).join(' ');

  it('refuses a query that asks for its own text many times', async () => {
    const query = `{ echo(message: "${'x'.repeat(20_000)}") { ${aliases(100, 'query')} } }`;
    const res = await gql({ query });
    expect(res.status).toBe(422);
    const json = (await res.json()) as ErrorResponse;
    expect(json.errors[0]?.message).toBe('The reply to this query would be too large');
  });

  it('counts fragments each time they are used', async () => {
    const fragment = `fragment F on EchoResult { ${aliases(100, 'query')} }`;
    const once = await gql({ query: `{ echo(message: "x") { ...F } } ${fragment}` });
    expect(once.status).toBe(200);
    const echoes = aliases(20, 'echo(message: "x") { ...F }');
    expect((await gql({ query: `{ ${echoes} } ${fragment}` })).status).toBe(422);
  });

  it('refuses aliases in introspection, also through a fragment', async () => {
    for (const query of [
      '{ a: __schema { queryType { name } } }',
      '{ __type(name: "Query") { ...T } } fragment T on __Type { a: name b: name }',
    ]) {
      const res = await gql({ query });
      expect(res.status, query).toBe(422);
      expect(((await res.json()) as ErrorResponse).errors[0]?.message).toContain('Aliases');
    }
  });

  it('answers the standard introspection query, and a few aliases', async () => {
    expect((await gql({ query: getIntrospectionQuery() })).status).toBe(200);
    const query = '{ a: echo(message: "1") { message } b: echo(message: "2") { message } }';
    expect(await (await gql({ query })).json()).toMatchObject({
      data: { a: { message: '1' }, b: { message: '2' } },
    });
  });

  it('refuses a query with too many tokens, and a body over 64 KB', async () => {
    expect((await gql({ query: `{ ${'__typename '.repeat(1_001)} }` })).status).toBe(400);
    expect((await gql({ query: '{ __typename }', pad: 'x'.repeat(65_536) })).status).toBe(413);
  });

  it('limits error replies, which repeat names from the query', async () => {
    const unused = Array.from({ length: 200 }, (_, n) => `$v${n}: Int`).join(' ');
    const query = `query ${'N'.repeat(60_000)}(${unused}) { __typename }`;
    const res = await gql({ query });
    expect(res.status).toBe(422);
    expect((await res.text()).length).toBeLessThan(1_000);
  });

  it('counts characters that JSON escapes', async () => {
    const query = `#${'\u0001'.repeat(9_000)}\n{ echo(message: "x") { ${aliases(90, 'query')} } }`;
    expect((await gql({ query })).status).toBe(422);
  });
});
