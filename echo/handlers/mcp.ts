/**
 * MCP echo over streamable HTTP. Stateless: every request builds its own
 * server, so nothing is kept between callers. The SDK's handler answers both
 * the current protocol (2026-07-28) and clients that still `initialize`.
 *
 * Any website may call it. The spec's Origin check protects servers on a private
 * network from DNS rebinding; this one is public and holds no data.
 */
import {
  acceptedContent,
  completable,
  createMcpHandler,
  inputRequired,
  inputResponse,
  McpServer,
  ResourceTemplate,
} from '@modelcontextprotocol/server';
import type { Context } from 'hono';
import { z } from 'zod';
import { MAX_BODY_BYTES } from '../limits';

const LIMITS = {
  maxRequestBodySize: MAX_BODY_BYTES,
  // A subscription holds a stream open to report changes, and nothing here changes.
  maxSubscriptions: 0,
};

/** Tells clients not to subscribe, which `maxSubscriptions` would refuse. */
const FIXED_LIST = { listChanged: false };

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

const handler = createMcpHandler(({ era }) => {
  const mcp = new McpServer(
    { name: 'restura-echo', title: 'Restura echo', version: '1.0.0' },
    { capabilities: { tools: FIXED_LIST, resources: FIXED_LIST, prompts: FIXED_LIST } }
  );

  mcp.registerTool(
    'echo',
    {
      title: 'Echo',
      description: 'Returns the text you send',
      inputSchema: z.object({ text: z.string() }),
      annotations: READ_ONLY,
    },
    ({ text: value }) => text(`echo:${value}`)
  );
  mcp.registerTool(
    'add',
    {
      title: 'Add',
      description: 'Adds two numbers and returns structured content',
      inputSchema: z.object({ a: z.number(), b: z.number() }),
      outputSchema: z.object({ sum: z.number() }),
      annotations: READ_ONLY,
    },
    ({ a, b }) => ({ ...text(String(a + b)), structuredContent: { sum: a + b } })
  );
  mcp.registerTool(
    'fail',
    {
      title: 'Fail',
      description: 'Returns a tool error (isError: true) with your reason',
      inputSchema: z.object({ reason: z.string() }),
      annotations: READ_ONLY,
    },
    ({ reason }) => ({ ...text(`failed: ${reason}`), isError: true })
  );
  // Asking the user needs the current protocol: an older client has no session
  // here for the question to travel on.
  if (era === 'modern') {
    mcp.registerTool(
      'confirm-deploy',
      {
        title: 'Confirm deploy',
        description: 'Asks you to confirm before it answers (elicitation). Deploys nothing.',
        inputSchema: z.object({ environment: z.string() }),
        annotations: READ_ONLY,
      },
      ({ environment }, ctx) => {
        const responses = ctx.mcpReq.inputResponses;
        if (acceptedContent(responses, 'confirm', z.object({ confirm: z.literal(true) }))) {
          return text(`deployed:${environment}`);
        }
        const answer = inputResponse(responses, 'confirm');
        if (answer.kind === 'elicit') return text('deploy:cancelled');
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `Deploy to ${environment}?`,
              requestedSchema: {
                type: 'object',
                properties: { confirm: { type: 'boolean' } },
                required: ['confirm'],
              },
            }),
          },
        });
      }
    );
  }

  mcp.registerResource(
    'readme',
    'echo://readme',
    { title: 'README', description: 'What this server offers', mimeType: 'text/markdown' },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: '# Restura echo\n\nA public MCP server for trying a client. It stores nothing.',
        },
      ],
    })
  );
  mcp.registerResource(
    'greeting',
    new ResourceTemplate('echo://greeting/{name}', { list: undefined }),
    { title: 'Greeting', description: 'Greets the name in the URI', mimeType: 'text/plain' },
    (uri, { name }) => ({
      contents: [{ uri: uri.href, mimeType: 'text/plain', text: `Hello ${String(name)}` }],
    })
  );
  mcp.registerPrompt(
    'greet',
    {
      title: 'Greet',
      description: 'A greeting prompt; the name argument has completions',
      argsSchema: z.object({
        name: completable(z.string(), (value) =>
          ['Ada', 'Alan', 'Grace'].filter((name) =>
            name.toLowerCase().startsWith(value.toLowerCase())
          )
        ),
      }),
    },
    ({ name }) => ({
      messages: [{ role: 'user', content: { type: 'text', text: `Please greet ${name}.` } }],
    })
  );
  return mcp;
}, LIMITS);

export const mcpEcho = (c: Context): Promise<Response> => handler.fetch(c.req.raw);
