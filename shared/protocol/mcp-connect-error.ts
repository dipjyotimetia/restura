import { findInErrorChain, messageWithRootCause } from './error-chain';

/** The address answered, but with a page or some other API's JSON. */
export const NOT_AN_MCP_SERVER =
  'This address answered, but not as an MCP server. Check the path (often /mcp).';

const PROBE_PREFIX = /^Version negotiation (?:probe )?failed: /;

/**
 * The client library's complaint about a reply that is no JSON-RPC message (its
 * schema for those is a union). The sign-in steps of a connect also parse JSON,
 * so their errors must not match.
 */
function isForeignReply(err: Error): err is Error {
  return (
    (err.name === 'ZodError' && err.message.includes('"invalid_union"')) ||
    err.message.startsWith('Unexpected content type') ||
    (PROBE_PREFIX.test(err.message) && err.cause instanceof SyntaxError)
  );
}

/**
 * Why an MCP connect failed, in words for the user. The library's own message
 * is a page of validator output for a reply that is not MCP, and names its
 * "version negotiation probe" for everything else.
 */
export function mcpConnectErrorMessage(err: unknown): string {
  const foreign = findInErrorChain(err, isForeignReply);
  if (foreign) {
    const type = /^Unexpected content type: (\S+)/.exec(foreign.message)?.[1];
    return type && type !== 'null' ? `${NOT_AN_MCP_SERVER} It sent ${type}.` : NOT_AN_MCP_SERVER;
  }
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 404 || status === 405) {
    return `${NOT_AN_MCP_SERVER} It answered HTTP ${status}.`;
  }
  const message = messageWithRootCause(err)
    .replace(PROBE_PREFIX, '')
    .replace(/^fetch failed (?=\S)/, 'Could not reach the server: ');
  return message.charAt(0).toUpperCase() + message.slice(1);
}
