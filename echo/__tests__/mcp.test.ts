// @vitest-environment node
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, it } from 'vitest';
import app from '../index';
import { resetRateLimiter } from '../middleware/rateLimiter';

async function connect(mode: 'auto' | 'legacy'): Promise<Client> {
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode } }
  );
  client.setRequestHandler('elicitation/create', async () => ({
    action: 'accept',
    content: { confirm: true },
  }));
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: async (input, init) => app.request(input.toString(), init),
    })
  );
  return client;
}

describe('MCP echo', () => {
  beforeEach(() => resetRateLimiter());

  it.each(['auto', 'legacy'] as const)('serves a client in %s mode', async (mode) => {
    const client = await connect(mode);
    expect(client.getServerCapabilities()).toMatchObject({
      tools: { listChanged: false },
      resources: { listChanged: false },
      prompts: { listChanged: false },
    });
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(
      mode === 'auto' ? ['echo', 'add', 'fail', 'confirm-deploy'] : ['echo', 'add', 'fail']
    );
    expect(await client.callTool({ name: 'echo', arguments: { text: 'hello' } })).toMatchObject({
      content: [{ type: 'text', text: 'echo:hello' }],
    });
    expect(await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } })).toMatchObject({
      structuredContent: { sum: 3 },
    });
    expect(await client.callTool({ name: 'fail', arguments: { reason: 'x' } })).toMatchObject({
      isError: true,
    });
    expect(await client.readResource({ uri: 'echo://greeting/Ada' })).toMatchObject({
      contents: [{ text: 'Hello Ada' }],
    });
    expect(
      await client.complete({
        ref: { type: 'ref/prompt', name: 'greet' },
        argument: { name: 'name', value: 'a' },
      })
    ).toMatchObject({ completion: { values: ['Ada', 'Alan'] } });
    await client.close();
  });

  it('asks before it "deploys"', async () => {
    const client = await connect('auto');
    expect(
      await client.callTool({ name: 'confirm-deploy', arguments: { environment: 'prod' } })
    ).toMatchObject({ content: [{ text: 'deployed:prod' }] });
    await client.close();
  });

  it('lets a page on any website call it', async () => {
    const res = await app.request('http://localhost/mcp', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,mcp-protocol-version',
      },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-headers')).toContain('mcp-protocol-version');
  });
});

describe('MCP echo limits', () => {
  beforeEach(() => resetRateLimiter());

  it('refuses a body over 1 MB', async () => {
    const res = await app.request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(1_048_576) }),
    });
    expect(res.status).toBe(413);
  });
});
