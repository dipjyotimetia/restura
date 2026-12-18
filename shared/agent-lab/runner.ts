import { fenceUntrusted, UNTRUSTED_DATA_NOTICE } from '../protocol/ai/untrusted';
import { checkJsonSchema, schemaErrorsText } from '../protocol/json-schema-check';
import { type ContextPacket, type GroundingSelection, renderContextPacket } from './grounding';
import { evaluateToolPolicy, type PermissionClass } from './policy';
import {
  type AgentToolDefinition,
  type GenerationMessage,
  type GenerationResponse,
  type ProviderRegistry,
  validateGenerationRequest,
} from './provider';
import { TraceEventSchema } from './schema';
import { MAX_PER_CALL_OUTPUT_TOKENS } from './tools';
import type {
  AgentDefinition,
  AgentPolicyProfile,
  AgentSuite,
  ContentBlock,
  CredentialRef,
  ToolSource,
  Trace,
  TraceEvent,
} from './types';

export type { PermissionClass } from './policy';

/**
 * `maxTokens` is a run-wide budget; a single call may ask for at most the
 * remaining budget, the model's known output cap, and the transport ceiling.
 */
export function clampOutputTokens(remaining: number, modelCap?: number): number {
  return Math.max(
    1,
    Math.min(remaining, modelCap && modelCap > 0 ? modelCap : Infinity, MAX_PER_CALL_OUTPUT_TOKENS)
  );
}

/**
 * Tool output fed back to the model is capped well under the desktop IPC
 * per-message ceiling (200k chars) so a large response cannot break the next turn.
 */
export const MAX_TOOL_OUTPUT_CHARS = 100_000;

function textOfBlock(block: ContentBlock): string {
  if (block.type === 'text' || block.type === 'reasoning-summary') return block.text;
  if (block.type === 'json') return JSON.stringify(block.value) ?? '';
  return '';
}

/** Cap a tool result for the next model turn, replacing the excess with a visible marker. */
export function truncateToolOutputForModel(
  blocks: ContentBlock[],
  maxChars = MAX_TOOL_OUTPUT_CHARS
): ContentBlock[] {
  const total = blocks.reduce((sum, block) => sum + textOfBlock(block).length, 0);
  if (total <= maxChars) return blocks;
  const text = blocks.map(textOfBlock).filter(Boolean).join('\n');
  // Never cut between the halves of a surrogate pair.
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  // Blocks that carry no text (images, documents, artifacts) are not what
  // overflowed; keep them rather than silently dropping the evidence.
  const kept = blocks.filter((block) => textOfBlock(block) === '' && block.type !== 'text');
  return [
    {
      type: 'text',
      text: `${text.slice(0, end)}\n[truncated: tool output was ${total} characters; only the first ${end} are shown]`,
    },
    ...kept,
  ];
}

/**
 * Wrap tool output in an untrusted-data fence before it re-enters the model
 * context. Text/JSON blocks are fenced individually; non-text blocks (images,
 * documents) pass through unchanged.
 */
export function fenceToolOutput(toolName: string, blocks: ContentBlock[]): ContentBlock[] {
  const kind = `tool-output:${toolName}`;
  return blocks.map((block): ContentBlock => {
    if (block.type === 'text') return { ...block, text: fenceUntrusted(kind, block.text) };
    if (block.type === 'json') {
      return { type: 'text', text: fenceUntrusted(kind, JSON.stringify(block.value) ?? '') };
    }
    return block;
  });
}

export interface AgentTool {
  definition: AgentToolDefinition;
  permissionClass: PermissionClass;
  execute(arguments_: unknown, context: { signal: AbortSignal }): Promise<ContentBlock[]>;
}

/** Platform adapters can own sessions (for example MCP) that must be closed
 * after every run, including cancellation and model failures. */
export interface ResolvedAgentTools {
  tools: AgentTool[];
  dispose?(): Promise<void> | void;
}

export interface ApprovalRequest {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  arguments: unknown;
  permissionClass: PermissionClass;
}

export interface AgentRunnerDependencies {
  providers: ProviderRegistry;
  resolveTools(
    sources: ToolSource[],
    signal?: AbortSignal
  ): Promise<AgentTool[] | ResolvedAgentTools>;
  resolveGrounding?(selection: GroundingSelection, signal?: AbortSignal): Promise<ContextPacket[]>;
  resolveCredential(ref: CredentialRef | undefined): Promise<string | undefined>;
  requestApproval?(request: ApprovalRequest): Promise<'approved' | 'denied'>;
  now?(): number;
  id?(): string;
}

export interface AgentRunRequest {
  suite: AgentSuite;
  taskId: string;
  agentId: string;
  trial: number;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  status: 'passed' | 'failed' | 'error' | 'cancelled';
  output: ContentBlock[];
  trace: Trace;
  error?: string;
}

type TraceEventInput = TraceEvent extends infer Event
  ? Event extends TraceEvent
    ? Omit<Event, 'id' | 'traceId' | 'sequence' | 'timestamp'>
    : never
  : never;

function outputBytes(blocks: ContentBlock[]): number {
  return new TextEncoder().encode(JSON.stringify(blocks)).byteLength;
}

function serializedBytes(value: unknown): number {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? 0 : new TextEncoder().encode(serialized).byteLength;
}

function messageInput(messages: GenerationMessage[]): ContentBlock[] {
  return messages.flatMap((message) => message.content);
}

function isValidTokenUsage(usage: unknown): usage is NonNullable<GenerationResponse['usage']> {
  if (typeof usage !== 'object' || usage === null) return false;
  const candidate = usage as Record<string, unknown>;
  return [candidate.inputTokens, candidate.outputTokens].every(
    (tokens) =>
      typeof tokens === 'number' &&
      Number.isFinite(tokens) &&
      Number.isInteger(tokens) &&
      tokens >= 0
  );
}

function awaitAbortableApproval(
  approval: Promise<'approved' | 'denied'>,
  signal: AbortSignal
): Promise<'approved' | 'denied'> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('agent run cancelled', 'AbortError'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    void approval.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export class AgentRunner {
  private readonly now: () => number;
  private readonly id: () => string;

  private readonly dependencies: AgentRunnerDependencies;

  constructor(dependencies: AgentRunnerDependencies) {
    this.dependencies = dependencies;
    this.now = dependencies.now ?? Date.now;
    this.id = dependencies.id ?? (() => crypto.randomUUID());
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const { suite, taskId, agentId, trial } = request;
    const task = suite.tasks.find((candidate) => candidate.id === taskId);
    const agent = suite.agents.find((candidate) => candidate.id === agentId);
    if (!task) throw new Error(`unknown task: ${taskId}`);
    if (!agent) throw new Error(`unknown agent: ${agentId}`);

    const startedAt = this.now();
    const trace: Trace = {
      id: this.id(),
      suiteId: suite.id,
      taskId,
      trial,
      agentId,
      startedAt,
      events: [],
    };
    const emit = (event: TraceEventInput): void => {
      trace.events.push(
        TraceEventSchema.parse({
          ...event,
          id: this.id(),
          traceId: trace.id,
          sequence: trace.events.length,
          timestamp: this.now(),
        })
      );
    };

    emit({ type: 'run.started', agentId });
    let output: ContentBlock[] = [];
    let status: AgentRunResult['status'] = 'error';
    let error: string | undefined;

    try {
      const result = await this.executeAgent(
        agent,
        task.input,
        suite.grounding,
        suite.policies ?? [],
        request.signal,
        startedAt,
        emit
      );
      output = result;
      status = 'passed';
    } catch (cause) {
      status = request.signal?.aborted ? 'cancelled' : 'error';
      error = cause instanceof Error ? cause.message : String(cause);
    }

    trace.finishedAt = this.now();
    emit({ type: 'run.completed', status });
    return error ? { status, output, trace, error } : { status, output, trace };
  }

  private async executeAgent(
    agent: AgentDefinition,
    input: ContentBlock[],
    grounding: GroundingSelection | undefined,
    policies: AgentPolicyProfile[],
    externalSignal: AbortSignal | undefined,
    startedAt: number,
    emit: (event: TraceEventInput) => void
  ): Promise<ContentBlock[]> {
    const abortController = new AbortController();
    const abort = (): void => abortController.abort(externalSignal?.reason);
    externalSignal?.addEventListener('abort', abort, { once: true });
    if (externalSignal?.aborted) abort();
    let disposeTools: (() => Promise<void> | void) | undefined;
    let wallTimer: ReturnType<typeof setTimeout>;
    const wallTimeout = new Promise<never>((_resolve, reject) => {
      wallTimer = setTimeout(() => {
        abortController.abort('wall-time limit exceeded');
        reject(new Error(`agent exceeded maxWallTimeMs (${agent.limits.maxWallTimeMs})`));
      }, agent.limits.maxWallTimeMs);
    });
    try {
      const withinWallTime = <Value>(operation: Promise<Value>): Promise<Value> =>
        Promise.race([operation, wallTimeout]);
      const resolvedTools = await withinWallTime(
        this.dependencies.resolveTools(agent.tools, abortController.signal)
      );
      const tools = Array.isArray(resolvedTools) ? resolvedTools : resolvedTools.tools;
      disposeTools = Array.isArray(resolvedTools) ? undefined : resolvedTools.dispose;
      const firstByName = new Map<string, AgentTool>();
      for (const tool of tools) {
        const first = firstByName.get(tool.definition.name);
        if (first) {
          // Names are truncated/sanitized upstream, so identical names often
          // come from different sources: name both so the author can tell.
          throw new Error(
            `duplicate resolved tool name: ${tool.definition.name} (${JSON.stringify(first.definition.description)} and ${JSON.stringify(tool.definition.description)})`
          );
        }
        firstByName.set(tool.definition.name, tool);
      }
      if (agent.handoffs?.length) {
        throw new Error('agent handoffs require a registered handoff runtime');
      }
      const policy = agent.policyId
        ? policies.find((candidate) => candidate.id === agent.policyId)
        : undefined;
      const toolsByName = new Map(tools.map((tool) => [tool.definition.name, tool]));
      // Eval-free validation (no Ajv): this runs in the Electron renderer, whose
      // CSP forbids `new Function`. The schema is not meta-validated, so only a
      // schema that is not a JSON object is rejected up front.
      for (const tool of tools) {
        const schema: unknown = tool.definition.inputSchema;
        if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
          throw new Error(
            `invalid input schema for tool ${tool.definition.name}: schema must be an object`
          );
        }
      }
      const provider = this.dependencies.providers.require(agent.model.providerId);
      const capabilities = await withinWallTime(provider.getCapabilities(agent.model.model));
      const contextPackets =
        grounding?.sourceIds.length === 0
          ? []
          : grounding
            ? this.dependencies.resolveGrounding
              ? await withinWallTime(
                  this.dependencies.resolveGrounding(grounding, abortController.signal)
                )
              : (() => {
                  throw new Error('agent suite requires a grounding resolver');
                })()
            : [];
      for (const packet of contextPackets) {
        emit({
          type: 'context.retrieved',
          sourceId: packet.sourceId,
          kind: packet.kind,
          bytes: new TextEncoder().encode(renderContextPacket(packet)).byteLength,
          truncated: packet.truncated,
        });
      }
      const evidence = contextPackets.map(renderContextPacket).join('\n\n');
      const messages: GenerationMessage[] = [
        {
          role: 'system',
          content: [
            { type: 'text', text: agent.instructions },
            { type: 'text' as const, text: UNTRUSTED_DATA_NOTICE },
            ...(evidence ? [{ type: 'text' as const, text: evidence }] : []),
          ],
        },
        { role: 'user', content: input },
      ];
      let toolCallCount = 0;
      let totalCostUSD = 0;
      let totalTokens = 0;
      let totalOutputBytes = 0;
      let continuationId: string | undefined;

      for (let step = 0; step < agent.limits.maxSteps; step += 1) {
        this.assertWithinLimits(agent, startedAt, toolCallCount, totalTokens, totalCostUSD);
        if (abortController.signal.aborted) throw new Error('agent run cancelled');
        const remainingTokens =
          agent.limits.maxTokens === undefined ? undefined : agent.limits.maxTokens - totalTokens;
        if (remainingTokens !== undefined && remainingTokens <= 0) {
          throw new Error(`agent exceeded maxTokens (${agent.limits.maxTokens})`);
        }

        const generationRequest = {
          model: agent.model,
          messages,
          tools: tools.map((tool) => tool.definition),
          ...(continuationId ? { continuationId } : {}),
          ...(remainingTokens === undefined
            ? {}
            : {
                maxOutputTokens: clampOutputTokens(remainingTokens, capabilities.maxOutputTokens),
              }),
        };
        const requestErrors = validateGenerationRequest(generationRequest, capabilities);
        if (requestErrors.length > 0) throw new Error(requestErrors.join('; '));

        emit({
          type: 'model.requested',
          providerId: agent.model.providerId,
          model: agent.model.model,
          input: messageInput(messages),
        });
        const modelStartedAt = this.now();
        let response: GenerationResponse;
        try {
          response = await withinWallTime(
            provider.generate(generationRequest, {
              signal: abortController.signal,
              resolveCredential: (ref) => this.dependencies.resolveCredential(ref),
            })
          );
        } catch (cause) {
          emit({
            type: 'model.failed',
            providerId: agent.model.providerId,
            model: agent.model.model,
            error: cause instanceof Error ? cause.message : String(cause),
            durationMs: this.now() - modelStartedAt,
          });
          throw cause;
        }
        const durationMs = this.now() - modelStartedAt;
        if (agent.limits.maxTokens !== undefined && response.usage === undefined) {
          const usageError = 'agent cannot enforce maxTokens because provider usage is unknown';
          emit({
            type: 'model.failed',
            providerId: agent.model.providerId,
            model: agent.model.model,
            error: usageError,
            durationMs,
          });
          throw new Error(usageError);
        }
        if (agent.limits.maxTokens !== undefined && !isValidTokenUsage(response.usage)) {
          const usageError = 'agent cannot enforce maxTokens because provider usage is invalid';
          emit({
            type: 'model.failed',
            providerId: agent.model.providerId,
            model: agent.model.model,
            error: usageError,
            durationMs,
          });
          throw new Error(usageError);
        }
        const responseTokens =
          (response.usage?.inputTokens ?? 0) + (response.usage?.outputTokens ?? 0);
        if (
          agent.limits.maxTokens !== undefined &&
          (totalTokens + responseTokens > agent.limits.maxTokens ||
            (totalTokens + responseTokens === agent.limits.maxTokens &&
              response.toolCalls.length > 0))
        ) {
          const limitError = `agent exceeded maxTokens (${agent.limits.maxTokens})`;
          emit({
            type: 'model.failed',
            providerId: agent.model.providerId,
            model: agent.model.model,
            error: limitError,
            durationMs,
          });
          throw new Error(limitError);
        }
        // Provider state is retained and replayed on later turns. Count it as well as the
        // normalized output so opaque reasoning/tool state cannot bypass the hard budget.
        const responseBytes =
          outputBytes(response.output) +
          (response.providerState === undefined ? 0 : serializedBytes(response.providerState));
        if (
          agent.limits.maxOutputBytes &&
          totalOutputBytes + responseBytes > agent.limits.maxOutputBytes
        ) {
          const limitError = `agent exceeded maxOutputBytes (${agent.limits.maxOutputBytes})`;
          emit({
            type: 'model.failed',
            providerId: agent.model.providerId,
            model: agent.model.model,
            error: limitError,
            durationMs,
          });
          throw new Error(limitError);
        }
        if (agent.limits.maxCostUSD !== undefined && response.costUSD === undefined) {
          const costError = 'agent cannot enforce maxCostUSD because provider cost is unknown';
          emit({
            type: 'model.failed',
            providerId: agent.model.providerId,
            model: agent.model.model,
            error: costError,
            durationMs,
          });
          throw new Error(costError);
        }
        totalOutputBytes += responseBytes;
        totalCostUSD += response.costUSD ?? 0;
        totalTokens += responseTokens;
        emit({
          type: 'model.completed',
          providerId: agent.model.providerId,
          model: agent.model.model,
          output: response.output,
          durationMs,
          usage: response.usage,
          costUSD: response.costUSD,
        });
        this.assertWithinLimits(agent, startedAt, toolCallCount, totalTokens, totalCostUSD);
        // A reply cut at the output cap, or a refusal, is not a finished answer:
        // never score it as one, and never run tool calls it may have half-written.
        if (response.stopReason === 'max-tokens') {
          throw new Error(
            'model output was cut off at the output token limit; raise maxTokens or the model cap'
          );
        }
        if (response.stopReason === 'refusal') {
          throw new Error('model declined to answer (refusal or provider content filter)');
        }
        continuationId = capabilities.continuation ? response.continuationId : undefined;

        if (response.toolCalls.length === 0) return response.output;

        messages.push({
          role: 'assistant',
          content: response.output,
          toolCalls: response.toolCalls,
          providerState: response.providerState,
        });
        const returnErrorsToModel = agent.limits.toolErrors !== 'fail-run';
        // A recoverable tool failure goes back to the model as an error result
        // (as production agent loops do), unless the suite asks to fail fast.
        const recoverToolError = (toolCallId: string, toolName: string, error: string): void => {
          if (!returnErrorsToModel) throw new Error(error);
          messages.push({
            role: 'tool',
            toolCallId,
            isError: true,
            content: fenceToolOutput(toolName, [{ type: 'text', text: `Error: ${error}` }]),
          });
        };
        for (const toolCall of response.toolCalls) {
          toolCallCount += 1;
          this.assertWithinLimits(agent, startedAt, toolCallCount, totalTokens, totalCostUSD);
          const tool = toolsByName.get(toolCall.name);
          if (!tool) {
            const unavailable = `model requested unavailable tool: ${toolCall.name}`;
            emit({
              type: 'tool.failed',
              toolCallId: toolCall.id,
              toolName: toolCall.name,
              error: unavailable,
              durationMs: 0,
            });
            recoverToolError(toolCall.id, toolCall.name, unavailable);
            continue;
          }
          // A `skipped` check (schema/arguments over the complexity budget) is
          // inconclusive and lets the call through rather than block a
          // legitimate run; the tool's own handler still rejects bad input.
          const argumentsCheck = checkJsonSchema(tool.definition.inputSchema, toolCall.arguments);
          if (!argumentsCheck.valid) {
            const validationError = `invalid arguments for tool ${toolCall.name}: ${schemaErrorsText(argumentsCheck.errors)}`;
            emit({
              type: 'tool.failed',
              toolCallId: toolCall.id,
              toolName: toolCall.name,
              error: validationError,
              durationMs: 0,
            });
            recoverToolError(toolCall.id, toolCall.name, validationError);
            continue;
          }
          emit({
            type: 'tool.requested',
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            arguments: toolCall.arguments,
            permissionClass: tool.permissionClass,
          });

          const policyDecision = evaluateToolPolicy(policy, tool.permissionClass);
          if (policyDecision.decision === 'allowed') {
            emit({
              type: 'policy.decision',
              subject: toolCall.name,
              decision: 'allowed',
              reason: policyDecision.reason,
            });
          } else {
            const approvalId = this.id();
            emit({
              type: 'approval.requested',
              approvalId,
              toolCallId: toolCall.id,
              permissionClass: tool.permissionClass,
            });
            const decision = this.dependencies.requestApproval
              ? await withinWallTime(
                  awaitAbortableApproval(
                    this.dependencies.requestApproval({
                      approvalId,
                      toolCallId: toolCall.id,
                      toolName: toolCall.name,
                      arguments: toolCall.arguments,
                      permissionClass: tool.permissionClass,
                    }),
                    abortController.signal
                  )
                )
              : 'denied';
            emit({ type: 'approval.resolved', approvalId, decision });
            emit({
              type: 'policy.decision',
              subject: toolCall.name,
              decision: decision === 'approved' ? 'allowed' : 'denied',
              reason: policyDecision.reason,
            });
            if (decision === 'denied') {
              // With no approver (headless/CI) a denial is final: there is no
              // one to ask again, so the run must not loop on re-requests.
              if (!this.dependencies.requestApproval) {
                throw new Error(`approval denied for tool: ${toolCall.name}`);
              }
              recoverToolError(
                toolCall.id,
                toolCall.name,
                `the user denied approval for tool ${toolCall.name}; do not retry it, choose another approach or finish`
              );
              continue;
            }
          }

          abortController.signal.throwIfAborted();

          const toolStartedAt = this.now();
          let toolOutput: ContentBlock[];
          try {
            toolOutput = await withinWallTime(
              tool.execute(toolCall.arguments, { signal: abortController.signal })
            );
          } catch (cause) {
            const toolError = cause instanceof Error ? cause.message : String(cause);
            emit({
              type: 'tool.failed',
              toolCallId: toolCall.id,
              toolName: toolCall.name,
              error: toolError,
              durationMs: this.now() - toolStartedAt,
            });
            // Cancellation and the wall clock end the run; a tool's own failure need not.
            if (abortController.signal.aborted) {
              throw new Error(`tool ${toolCall.name} failed: ${toolError}`);
            }
            if (!returnErrorsToModel) throw new Error(`tool ${toolCall.name} failed: ${toolError}`);
            recoverToolError(
              toolCall.id,
              toolCall.name,
              `tool ${toolCall.name} failed: ${toolError}`
            );
            continue;
          }
          totalOutputBytes += outputBytes(toolOutput);
          if (agent.limits.maxOutputBytes && totalOutputBytes > agent.limits.maxOutputBytes) {
            const limitError = `agent exceeded maxOutputBytes (${agent.limits.maxOutputBytes})`;
            emit({
              type: 'tool.failed',
              toolCallId: toolCall.id,
              toolName: toolCall.name,
              error: limitError,
              durationMs: this.now() - toolStartedAt,
            });
            throw new Error(`tool ${toolCall.name} failed: ${limitError}`);
          }
          emit({
            type: 'tool.completed',
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            output: toolOutput,
            durationMs: this.now() - toolStartedAt,
          });
          messages.push({
            role: 'tool',
            toolCallId: toolCall.id,
            content: fenceToolOutput(toolCall.name, truncateToolOutputForModel(toolOutput)),
          });
        }
      }
      throw new Error(`agent exceeded maxSteps (${agent.limits.maxSteps})`);
    } finally {
      await disposeTools?.();
      clearTimeout(wallTimer!);
      externalSignal?.removeEventListener('abort', abort);
    }
  }

  private assertWithinLimits(
    agent: AgentDefinition,
    startedAt: number,
    toolCallCount: number,
    totalTokens: number,
    totalCostUSD: number
  ): void {
    if (this.now() - startedAt > agent.limits.maxWallTimeMs) {
      throw new Error(`agent exceeded maxWallTimeMs (${agent.limits.maxWallTimeMs})`);
    }
    if (agent.limits.maxToolCalls && toolCallCount > agent.limits.maxToolCalls) {
      throw new Error(`agent exceeded maxToolCalls (${agent.limits.maxToolCalls})`);
    }
    if (agent.limits.maxTokens && totalTokens > agent.limits.maxTokens) {
      throw new Error(`agent exceeded maxTokens (${agent.limits.maxTokens})`);
    }
    if (agent.limits.maxCostUSD !== undefined && totalCostUSD > agent.limits.maxCostUSD) {
      throw new Error(`agent exceeded maxCostUSD (${agent.limits.maxCostUSD})`);
    }
  }
}
