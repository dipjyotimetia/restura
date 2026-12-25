import { describe, expect, it } from 'vitest';
import { mcpConnectErrorMessage, NOT_AN_MCP_SERVER } from './mcp-connect-error';

const named = (name: string, message: string) => Object.assign(new Error(message), { name });
const probe = (cause: Error) =>
  new Error(`Version negotiation probe failed: ${cause.message}`, { cause });

describe('mcpConnectErrorMessage', () => {
  it('says plainly that the address is no MCP server, without the validator output', () => {
    const zod = named('ZodError', '[ { "code": "invalid_union" } ]');
    for (const err of [zod, probe(zod), probe(new SyntaxError('Unexpected end of JSON input'))]) {
      expect(mcpConnectErrorMessage(err)).toBe(NOT_AN_MCP_SERVER);
    }
    expect(mcpConnectErrorMessage(probe(new Error('Unexpected content type: text/html')))).toBe(
      `${NOT_AN_MCP_SERVER} It sent text/html.`
    );
    expect(mcpConnectErrorMessage(new Error('Unexpected content type: null'))).toBe(
      NOT_AN_MCP_SERVER
    );
    const missing = Object.assign(new Error('Error POSTing to endpoint: <h1>'), { status: 404 });
    expect(mcpConnectErrorMessage(missing)).toBe(`${NOT_AN_MCP_SERVER} It answered HTTP 404.`);
  });

  it('keeps the reason of any other failure, without the word "probe"', () => {
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:1');
    const failed = new TypeError('fetch failed', { cause: refused });
    expect(mcpConnectErrorMessage(probe(failed))).toBe(
      'Could not reach the server: connect ECONNREFUSED 127.0.0.1:1'
    );
    expect(
      mcpConnectErrorMessage(new Error('Version negotiation failed: the server answered HTTP 500'))
    ).toBe('The server answered HTTP 500');
    expect(mcpConnectErrorMessage('odd')).toBe('Odd');
  });
});
