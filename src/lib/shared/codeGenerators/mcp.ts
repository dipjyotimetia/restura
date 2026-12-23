import type { McpRequest } from '@/types';
import { escapeShell } from './types';

export interface McpGenerateOptions {
  request: McpRequest;
  /** JSON-RPC method to invoke; defaults to defaultMethod or 'tools/list' */
  method?: string;
  /** Params object for the call; will be JSON.stringified */
  params?: unknown;
}

function enabledHeaders(req: McpRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of req.headers) {
    if (h.enabled && h.key.trim()) out[h.key.trim()] = h.value;
  }
  return out;
}

/**
 * The call's params as JSON text. Text that isn't JSON yet (half-typed, or with a
 * bare `{{variable}}`) goes in as typed: the dialog must open while editing.
 */
function paramsText(opts: McpGenerateOptions): string | undefined {
  if (opts.params !== undefined) return JSON.stringify(opts.params);
  const typed = opts.request.defaultParams?.trim();
  if (!typed) return undefined;
  try {
    return JSON.stringify(JSON.parse(typed));
  } catch {
    return typed;
  }
}

function generateCurl(opts: McpGenerateOptions): string {
  if (opts.request.transport === 'stdio') {
    return '# The stdio transport talks to a local process over stdin/stdout; there is no HTTP request to express as cURL.';
  }
  const method = opts.method ?? opts.request.defaultMethod ?? 'tools/list';
  const params = paramsText(opts);
  const body = `{"jsonrpc":"2.0","id":1,"method":${JSON.stringify(method)}${params ? `,"params":${params}` : ''}}`;
  const headerArgs = Object.entries({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...enabledHeaders(opts.request),
  })
    .map(([k, v]) => `  -H ${escapeShell(`${k}: ${v}`)}`)
    .join(' \\\n');
  return `curl -X POST \\
${headerArgs} \\
  --data-raw ${escapeShell(body)} \\
  ${escapeShell(opts.request.url)}`;
}

function generateTypeScriptSdk(opts: McpGenerateOptions): string {
  const method = opts.method ?? opts.request.defaultMethod ?? 'tools/list';
  const params = paramsText(opts);
  const stdio = opts.request.transport === 'stdio' ? opts.request.stdio : undefined;
  const transportClass =
    opts.request.transport === 'http-sse' ? 'SSEClientTransport' : 'StreamableHTTPClientTransport';
  // Env values are deliberately omitted (they commonly hold secrets).
  const importLine = stdio
    ? `import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';`
    : `import { Client, ${transportClass} } from '@modelcontextprotocol/client';`;
  const transportLine = stdio
    ? `const transport = new StdioClientTransport({
  command: ${JSON.stringify(stdio.command)},
  args: ${JSON.stringify(stdio.args.filter((a) => a.trim() !== ''))},${stdio.cwd ? `\n  cwd: ${JSON.stringify(stdio.cwd)},` : ''}
  // env: { ... } — add the variables this server needs
});`
    : `const transport = new ${transportClass}(new URL(${JSON.stringify(opts.request.url)}));`;
  return `// npm i @modelcontextprotocol/client zod
${importLine}
import { z } from 'zod';

${transportLine}
const client = new Client(
  { name: 'restura-generated', version: '1.0.0' },
  { capabilities: {}, versionNegotiation: { mode: ${stdio ? "'legacy'" : "'auto'"} } }
);

await client.connect(transport);

const result = await client.request(
  { method: ${JSON.stringify(method)}${params ? `, params: ${params}` : ''} },
  z.unknown()
);
console.log(result);

await client.close();`;
}

export const mcpCodeGenerators = {
  curl: { name: 'cURL (raw JSON-RPC)', generate: generateCurl },
  typescriptSdk: {
    name: 'TypeScript (@modelcontextprotocol/client)',
    generate: generateTypeScriptSdk,
  },
};

export type McpCodeGeneratorType = keyof typeof mcpCodeGenerators;
