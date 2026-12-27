import { createServer, type Server } from 'node:http';
import { localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import {
  acceptedContent,
  completable,
  createMcpHandler,
  inputRequired,
  inputResponse,
  McpServer,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { applyCors, bindLocalhost, closeServer, handlePreflight } from '../utils/serverHelpers';

export interface MockMcpV2ServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
  publishChanges: () => void;
}

/** The spec's DNS-rebinding guard: 403 for a page that is not on this computer. */
const originAllowed = localhostOriginValidation();

const SERVER_INFO = { name: 'restura-mock-mcp-v2', version: '2.0.0' };

/**
 * v2's fetch-native handler serves both protocol eras: default clients receive
 * the legacy initialize flow and auto-negotiating clients receive modern
 * `server/discover`, cache hints, and subscription streams.
 */
export async function startMockMcpV2Server(
  opts: { port?: number; legacy?: 'stateless' | 'reject' } = {}
): Promise<MockMcpV2ServerHandle> {
  const buildServer: Parameters<typeof createMcpHandler>[0] = ({ era }) => {
    const mcp = new McpServer(SERVER_INFO, {
      // Advertise resource subscriptions so modern `subscriptions/listen`
      // honors `resourceSubscriptions` (#872).
      capabilities: { resources: { subscribe: true } },
      cacheHints: { 'tools/list': { ttlMs: 1_000, cacheScope: 'private' } },
    });

    mcp.registerTool(
      'echo',
      {
        description: 'Echoes text and reports the negotiated protocol era',
        inputSchema: z.object({ text: z.string() }),
      },
      async ({ text }) => ({ content: [{ type: 'text', text: `${era}:${text}` }] })
    );
    mcp.registerTool(
      'add',
      {
        description: 'Adds two numbers',
        inputSchema: z.object({ a: z.number(), b: z.number() }),
      },
      async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] })
    );
    mcp.registerTool(
      'fail',
      {
        description: 'Returns an MCP tool error result',
        inputSchema: z.object({ reason: z.string() }),
      },
      async ({ reason }) => ({
        content: [{ type: 'text', text: `failed: ${reason}` }],
        isError: true,
      })
    );
    mcp.registerTool(
      'header-echo',
      {
        description: 'Exercises the v2 HTTP-header-capable tool schema path',
        inputSchema: z.object({ value: z.string().meta({ 'x-mcp-header': 'X-Restura-Mock' }) }),
      },
      async ({ value }) => ({ content: [{ type: 'text', text: `header:${value}` }] })
    );
    mcp.registerTool(
      'confirm-deploy',
      {
        description: 'Exercises v2 input_required multi-round trips',
        inputSchema: z.object({ environment: z.string() }),
      },
      async ({ environment }, ctx) => {
        const confirmed = acceptedContent(
          ctx.mcpReq.inputResponses,
          'confirm',
          z.object({ confirm: z.literal(true) })
        );
        if (confirmed) return { content: [{ type: 'text', text: `deployed:${environment}` }] };
        const answer = inputResponse(ctx.mcpReq.inputResponses, 'confirm');
        if (answer.kind === 'elicit' && answer.action !== 'accept') {
          return { content: [{ type: 'text', text: `deploy:${answer.action}` }] };
        }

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

    mcp.registerTool(
      'ask-model',
      {
        description: 'Exercises v2 input_required sampling',
        inputSchema: z.object({ question: z.string() }),
      },
      async ({ question }, ctx) => {
        const answer = inputResponse(ctx.mcpReq.inputResponses, 'answer');
        if (answer.kind === 'sampling') {
          const content = answer.result.content;
          const text = !Array.isArray(content) && content.type === 'text' ? content.text : '';
          return { content: [{ type: 'text', text: `model:${answer.result.model}:${text}` }] };
        }
        return inputRequired({
          inputRequests: {
            answer: inputRequired.createMessage({
              messages: [{ role: 'user', content: { type: 'text', text: question } }],
              maxTokens: 64,
            }),
          },
        });
      }
    );
    mcp.registerTool(
      'list-roots',
      {
        description: 'Exercises v2 input_required roots/list',
        inputSchema: z.object({}),
      },
      async (_args, ctx) => {
        const answer = inputResponse(ctx.mcpReq.inputResponses, 'roots');
        if (answer.kind === 'roots') {
          return {
            content: [{ type: 'text', text: answer.roots.map((root) => root.uri).join(',') }],
          };
        }
        return inputRequired({ inputRequests: { roots: inputRequired.listRoots() } });
      }
    );

    mcp.registerResource(
      'readme',
      'restura-v2://readme',
      { title: 'V2 README', description: 'Modern mock resource', mimeType: 'text/markdown' },
      async (uri) => ({
        contents: [{ uri: uri.toString(), mimeType: 'text/markdown', text: '# Restura v2 mock' }],
      })
    );
    mcp.registerResource(
      'config',
      'restura-v2://config.json',
      {
        title: 'V2 Config',
        description: 'Modern mock configuration',
        mimeType: 'application/json',
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify({ protocolEra: era, cacheable: true }),
          },
        ],
      })
    );
    mcp.registerPrompt(
      'greet',
      {
        title: 'Greet',
        description: 'Returns a modern greeting prompt',
        argsSchema: z.object({
          name: completable(z.string(), (value) =>
            ['Ada', 'Alan', 'Grace'].filter((candidate) =>
              candidate.toLowerCase().startsWith(value.toLowerCase())
            )
          ),
        }),
      },
      ({ name }) => ({
        messages: [{ role: 'user', content: { type: 'text', text: `Hello ${name} from ${era}` } }],
      })
    );
    return mcp;
  };
  const handler = createMcpHandler(buildServer, opts.legacy ? { legacy: opts.legacy } : undefined);
  const nodeHandler = toNodeHandler(handler);
  const server: Server = createServer((req, res) => {
    applyCors(res, {
      methods: 'POST,GET,DELETE,OPTIONS',
      exposeHeaders: 'mcp-session-id',
    });
    if (!originAllowed(req, res)) return;
    if (handlePreflight(req, res)) return;
    if (!req.url?.startsWith('/mcp')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    void nodeHandler(req, res);
  });
  const port = await bindLocalhost(server, opts.port);

  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    close: async () => {
      await handler.close();
      await closeServer(server);
    },
    publishChanges: () => {
      handler.notify.toolsChanged();
      handler.notify.promptsChanged();
      handler.notify.resourcesChanged();
      handler.notify.resourceUpdated('restura-v2://config.json');
    },
  };
}
