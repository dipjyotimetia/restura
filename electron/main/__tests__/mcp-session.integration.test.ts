// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type MockMcpRawServerHandle,
  startMockMcpRawServer,
} from '../../../e2e/mocks/mcpRawServer';
import {
  connectMcpSdkClient,
  type McpSdkClient,
  type McpSdkConnectOptions,
  setMcpClientVersion,
} from '../handlers/mcp-sdk-client';
import { disposeMcpSdkClient, mcpDisposalsSettled } from '../handlers/mcp-session-dispose';

/** The real SDK client against a server that expires sessions and bends the rules. */

let server: MockMcpRawServerHandle;
let client: McpSdkClient | undefined;
const events = {
  onNotification: vi.fn(async () => undefined),
  onError: vi.fn(),
  onClose: vi.fn(),
};

beforeEach(async () => {
  server = await startMockMcpRawServer();
});

afterEach(async () => {
  await client?.close().catch(() => undefined);
  client = undefined;
  await server.close();
  vi.clearAllMocks();
});

async function connect(
  extra: Pick<McpSdkConnectOptions, 'era'> = {},
  fetchFn: typeof fetch = globalThis.fetch
): Promise<McpSdkClient> {
  client = await connectMcpSdkClient({
    url: new URL(server.url),
    transport: 'streamable-http',
    transportOptions: { fetch: fetchFn, requestInit: {} },
    events,
    ...extra,
  });
  return client;
}

describe('an expired session (404 with a session id)', () => {
  it('starts a new session once and retries, for requests that fail together', async () => {
    const mcp = await connect();
    await mcp.request('resources/subscribe', { uri: 'raw://gone' }, 5000);
    server.forgetSessions();

    const results = await Promise.all([
      mcp.request('tools/call', { name: 'book', arguments: { room: 'single' } }, 5000),
      mcp.request('tools/list', undefined, 5000),
    ]);

    expect(results[0]).toMatchObject({ content: [{ text: 'called book' }] });
    expect(results[1]).toMatchObject({ tools: expect.any(Array) });
    expect(server.initializeCount()).toBe(2);
    expect(server.toolArguments()).toHaveLength(1);
    expect(server.subscribedUris()).toEqual(['raw://gone']);
    // The connection never closed as far as the app is concerned.
    expect(events.onClose).not.toHaveBeenCalled();
  });

  it('says what happened when no new session can be started', async () => {
    let down = false;
    const fetchFn: typeof fetch = async (input, init) => {
      if (down && String(init?.body).includes('"method":"initialize"')) throw new Error('refused');
      return globalThis.fetch(input, init);
    };
    const mcp = await connect({}, fetchFn);
    server.forgetSessions();
    down = true;
    await expect(mcp.request('tools/list', undefined, 5000)).rejects.toThrow(
      'MCP session expired; could not start a new one'
    );
    expect(events.onClose).not.toHaveBeenCalled();

    // The connection is still usable once the server answers again.
    down = false;
    await expect(mcp.request('tools/list', undefined, 5000)).resolves.toBeDefined();
  });

  it('is reported, not repaired, in a conformance run', async () => {
    const mcp = await connect({ era: 'legacy' });
    server.forgetSessions();
    await expect(mcp.request('tools/list', undefined, 5000)).rejects.toMatchObject({ status: 404 });
    expect(server.initializeCount()).toBe(1);
  });
});

it('ends the session with DELETE on disconnect, before the transport closes', async () => {
  const mcp = await connect();
  disposeMcpSdkClient(mcp);
  await mcpDisposalsSettled();
  expect(server.deletedSessions()).toHaveLength(1);
});

it('returns a tool result that does not match its outputSchema', async () => {
  const mcp = await connect();
  await mcp.request('tools/list', undefined, 5000);

  await expect(mcp.request('tools/call', { name: 'wrong-output' }, 5000)).resolves.toMatchObject({
    structuredContent: { n: 'three' },
  });
  await expect(mcp.request('tools/call', { name: 'no-output' }, 5000)).resolves.toMatchObject({
    content: [{ text: 'nothing structured' }],
  });
});

it("keeps the server's code for a missing resource", async () => {
  const mcp = await connect();
  await expect(mcp.request('resources/read', { uri: 'raw://gone' }, 5000)).rejects.toMatchObject({
    code: -32002,
    message: 'Resource not found',
    data: { uri: 'raw://gone' },
  });
});

it('sends the app version as clientInfo.version', async () => {
  setMcpClientVersion('9.8.7');
  await connect();
  expect(server.clientVersion()).toBe('9.8.7');
});
