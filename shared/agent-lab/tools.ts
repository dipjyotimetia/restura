import type { AgentTool, PermissionClass } from './runner';
import type { AgentToolSourceAdapter } from './tool-resolver';
import type { ContentBlock, ToolSource } from './types';

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

export interface AgentMcpClient {
  listTools(signal?: AbortSignal): Promise<McpToolDescriptor[]>;
  callTool(name: string, arguments_: unknown, signal?: AbortSignal): Promise<ContentBlock[]>;
}

export interface CreateMcpToolsOptions {
  /** Namespacing prevents collisions between independent local MCP sessions. */
  nameForTool?(remoteName: string): string;
  /** Sees the allowed server descriptors (annotations included) before tools are built. */
  inspectDescriptors?(descriptors: McpToolDescriptor[]): void;
  /**
   * Refuse a server that would expose more tools than one model call can carry
   * (the desktop IPC limit), with an actionable message instead of an opaque
   * validation failure at the call. Unset means no cap (the CLI).
   */
  maxTools?: number;
  /** Human label for the server in errors (defaults to the connection id). */
  sourceLabel?: string;
}

/** Most tools one desktop AI Lab model call carries (IPC `tools max(32)`). */
export const MAX_AGENT_TOOLS_PER_CALL = 32;

/**
 * Per-call output ceiling: the desktop IPC schema (`AiLabCompleteBase`) rejects
 * larger values. 128K matches current Claude / GPT output caps; reasoning
 * counts as output, so a lower ceiling starves thinking models.
 */
export const MAX_PER_CALL_OUTPUT_TOKENS = 128_000;

/** Longest tool description one desktop AI Lab model call carries (IPC `description max(4000)`). */
export const MAX_AGENT_TOOL_DESCRIPTION_LENGTH = 4_000;

const DESCRIPTION_TRUNCATION_MARK = '…';

/**
 * Bound a tool description to the per-call ceiling. MCP servers control their
 * descriptions; an overlong one must not make every model call fail.
 */
export function clampToolDescription(description: string): string {
  if (description.length <= MAX_AGENT_TOOL_DESCRIPTION_LENGTH) return description;
  return (
    description.slice(0, MAX_AGENT_TOOL_DESCRIPTION_LENGTH - DESCRIPTION_TRUNCATION_MARK.length) +
    DESCRIPTION_TRUNCATION_MARK
  );
}

/** Provider tool-name ceiling (OpenAI/Anthropic) and the desktop IPC `name max(64)`. */
export const MAX_AGENT_TOOL_NAME_LENGTH = 64;

/**
 * Namespaced, provider-safe name for an MCP tool exposed to an agent:
 * `mcp_<sourceId>_<remoteName>`, non `[a-zA-Z0-9_-]` replaced with `_`,
 * capped at 64 characters. Truncation can collide; callers that merge sources
 * should detect duplicates (the runner rejects duplicate tool names).
 */
export function mcpAgentToolName(sourceId: string, remoteName: string): string {
  return `mcp_${sourceId}_${remoteName}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, MAX_AGENT_TOOL_NAME_LENGTH);
}

function permissionForMcpTool(tool: McpToolDescriptor): PermissionClass {
  const hints = tool.annotations;
  if (hints?.destructiveHint) return 'destructive';
  // MCP annotations are untrusted hints, not authorization: they may only move a
  // tool to a class at least as strict as `mutation`. `network` is reserved for a
  // tool that declares itself both read-only and open-world, so a server cannot
  // drop a mutating tool below `mutation` by declaring `openWorldHint` alone.
  if (hints?.openWorldHint === true && hints.readOnlyHint === true) return 'network';
  return 'mutation';
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, candidate: unknown) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
    return Object.fromEntries(
      Object.entries(candidate as Record<string, unknown>).sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0
      )
    );
  });
}

/**
 * Stable `sha256:<hex>` fingerprint of what a model reads about an MCP tool:
 * its name, description, input schema and annotations. Key order does not
 * change it; any wording or schema change does.
 */
export async function mcpToolDefinitionHash(tool: McpToolDescriptor): Promise<string> {
  const canonical = canonicalJson({
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: tool.inputSchema ?? {},
    annotations: tool.annotations ?? {},
  });
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical)
  );
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0'));
  return `sha256:${hex.join('')}`;
}

/** Pins for every descriptor, keyed by remote tool name (what `pinnedTools` stores). */
export async function pinMcpToolDefinitions(
  descriptors: readonly McpToolDescriptor[]
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    descriptors.map(async (tool) => [tool.name, await mcpToolDefinitionHash(tool)] as const)
  );
  return Object.fromEntries(entries);
}

async function assertPinnedDefinitions(
  source: Extract<ToolSource, { kind: 'mcp' }>,
  descriptors: readonly McpToolDescriptor[],
  label: string
): Promise<void> {
  const pins = source.pinnedTools;
  if (!pins) return;
  const byName = new Map(descriptors.map((tool) => [tool.name, tool]));
  const missing = Object.keys(pins).filter((name) => !byName.has(name));
  if (missing.length > 0)
    throw new Error(`MCP server "${label}" no longer exposes pinned tools: ${missing.join(', ')}`);
  const changed: string[] = [];
  for (const [name, expected] of Object.entries(pins)) {
    const tool = byName.get(name);
    if (tool && (await mcpToolDefinitionHash(tool)) !== expected) changed.push(name);
  }
  if (changed.length > 0)
    throw new Error(
      `MCP server "${label}" changed pinned tool definitions since they were reviewed: ${changed.join(', ')}. Review the new definitions and pin them again`
    );
}

export async function createMcpTools(
  source: Extract<ToolSource, { kind: 'mcp' }>,
  client: AgentMcpClient,
  signal?: AbortSignal,
  options: CreateMcpToolsOptions = {}
): Promise<AgentTool[]> {
  const allowed = source.allowedTools ? new Set(source.allowedTools) : undefined;
  const descriptors = await client.listTools(signal);
  if (allowed) {
    const available = new Set(descriptors.map((tool) => tool.name));
    const missing = [...allowed].filter((name) => !available.has(name));
    if (missing.length > 0)
      throw new Error(`MCP server did not expose allowed tools: ${missing.join(', ')}`);
  }
  const exposed = descriptors.filter((tool) => !allowed || allowed.has(tool.name));
  if (options.maxTools !== undefined && exposed.length > options.maxTools) {
    const label = options.sourceLabel ?? source.connectionId;
    throw new Error(
      allowed
        ? `MCP server "${label}" allows ${exposed.length} tools; list at most ${options.maxTools} in allowedTools`
        : `MCP server "${label}" exposes ${exposed.length} tools; set allowedTools to at most ${options.maxTools} of them`
    );
  }
  await assertPinnedDefinitions(source, descriptors, options.sourceLabel ?? source.connectionId);
  options.inspectDescriptors?.(exposed);
  return exposed.map((tool) => ({
    definition: {
      name: options.nameForTool?.(tool.name) ?? tool.name,
      description: clampToolDescription(tool.description ?? tool.name),
      inputSchema: tool.inputSchema,
    },
    permissionClass: permissionForMcpTool(tool),
    execute: (arguments_, context) => client.callTool(tool.name, arguments_, context.signal),
  }));
}

export interface SandboxExecutionRequest {
  language: string;
  code: string;
  files?: Record<string, string>;
  timeoutMs: number;
  network: 'disabled' | 'restricted';
  maxOutputBytes: number;
}

export interface SandboxExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  artifacts?: Array<{ name: string; mimeType: string; data: string }>;
}

export interface SandboxProvider {
  readonly id: string;
  /** Languages the provider runs; the first is what the agent tool sends. Defaults to javascript. */
  readonly languages?: readonly string[];
  /**
   * What a call can do outside the sandbox. Defaults to `process` (approval
   * required); a provider with no host I/O may declare `read`.
   */
  readonly permissionClass?: PermissionClass;
  execute(request: SandboxExecutionRequest, signal?: AbortSignal): Promise<SandboxExecutionResult>;
}

export class SandboxRegistry {
  private readonly providers = new Map<string, SandboxProvider>();

  constructor(providers: SandboxProvider[] = []) {
    for (const provider of providers) this.register(provider);
  }

  register(provider: SandboxProvider): void {
    if (this.providers.has(provider.id))
      throw new Error(`duplicate sandbox provider: ${provider.id}`);
    this.providers.set(provider.id, provider);
  }

  require(id: string): SandboxProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`unknown sandbox provider: ${id}`);
    return provider;
  }

  list(): SandboxProvider[] {
    return [...this.providers.values()];
  }
}

/** Per-call ceilings the agent tool asks of a sandbox; providers clamp further to their own caps. */
export const SANDBOX_TOOL_LIMITS = { timeoutMs: 5_000, maxOutputBytes: 64 * 1024 } as const;

/** Provider-facing tool names must fit `^[a-zA-Z0-9_-]{1,64}$` for every model API. */
export function sandboxToolName(sandboxId: string): string {
  return `run_code_${sandboxId.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);
}

function parseSandboxArguments(arguments_: unknown): {
  code: string;
  files?: Record<string, string>;
} {
  if (!arguments_ || typeof arguments_ !== 'object') throw new Error('sandbox tool needs { code }');
  const { code, files } = arguments_ as { code?: unknown; files?: unknown };
  if (typeof code !== 'string' || code.length === 0)
    throw new Error('sandbox tool needs a code string');
  if (files === undefined) return { code };
  if (
    !files ||
    typeof files !== 'object' ||
    Array.isArray(files) ||
    Object.values(files).some((value) => typeof value !== 'string')
  ) {
    throw new Error('sandbox tool files must map names to strings');
  }
  return { code, files: files as Record<string, string> };
}

/** Expose each `sandbox` tool source as one `run_code_<id>` tool backed by a registered provider. */
export function createSandboxToolSourceAdapter(
  registry: SandboxRegistry,
  limits: { timeoutMs: number; maxOutputBytes: number } = SANDBOX_TOOL_LIMITS
): AgentToolSourceAdapter {
  return {
    kind: 'sandbox',
    assertSource(source) {
      if (source.kind === 'sandbox') registry.require(source.sandboxId);
    },
    async resolve(source) {
      if (source.kind !== 'sandbox') {
        throw new Error(`sandbox adapter cannot resolve ${source.kind} tools`);
      }
      const provider = registry.require(source.sandboxId);
      const language = provider.languages?.[0] ?? 'javascript';
      return [
        {
          definition: {
            name: sandboxToolName(provider.id),
            description:
              `Run ${language} in an isolated sandbox (${provider.id}) with no network or filesystem. ` +
              'Print results with console.log; read inputs from the global `files` object. ' +
              'Returns exitCode, stdout and stderr.',
            inputSchema: {
              type: 'object',
              properties: {
                code: { type: 'string', description: `${language} source to run` },
                files: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                  description: 'Optional read-only text inputs, exposed as globalThis.files',
                },
              },
              required: ['code'],
              additionalProperties: false,
            },
          },
          permissionClass: provider.permissionClass ?? 'process',
          async execute(arguments_, { signal }) {
            const input = parseSandboxArguments(arguments_);
            const result = await provider.execute(
              {
                language,
                code: input.code,
                ...(input.files ? { files: input.files } : {}),
                timeoutMs: limits.timeoutMs,
                network: 'disabled',
                maxOutputBytes: limits.maxOutputBytes,
              },
              signal
            );
            return [{ type: 'json', value: result }];
          },
        },
      ];
    },
  };
}
