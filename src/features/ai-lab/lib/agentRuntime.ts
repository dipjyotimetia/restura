import {
  type AgentBundle,
  AgentRunner,
  type AgentSuite,
  type AgentSuiteReport,
  AgentSuiteRunner,
  type AgentToolResolver,
  aggregateJudgeVotes,
  applyAgentBundleBaseline,
  CallbackProviderAdapter,
  clampToolDescription,
  completionToGenerationResponse,
  createAgentToolResolver,
  createFixtureToolSourceAdapter,
  createSandboxToolSourceAdapter,
  evaluateAgentBundleBaseline,
  type GenerationRequest,
  generationMessagesToWire,
  type JudgeFailure,
  type JudgeModelVote,
  MAX_AGENT_TOOLS_PER_CALL,
  type ModelRef,
  ProviderRegistry,
  validateGenerationRequest,
} from '@shared/agent-lab';
import { createDefaultSandboxRegistry } from '@shared/agent-lab/sandbox-quickjs';
import { extractFirstJsonObject } from '@shared/protocol/ai/json-extract';
import type { CompletionResult } from '@shared/protocol/ai/types';
import { fenceUntrusted, UNTRUSTED_DATA_NOTICE } from '@shared/protocol/ai/untrusted';
import type { AiLabProviderConfig } from '../types';
import { createDesktopA2aToolSourceAdapter } from './agentA2aTools';
import { resolveDesktopGrounding } from './agentGrounding';
import { createMcpAgentToolSourceAdapter } from './agentMcpTools';
import { capabilitiesForDesktopModel, knownCostForCompletion } from './agentModelCapabilities';
import { createResturaRequestToolSourceAdapter } from './agentTools';
import { completeLlm, type LlmCallSpec, specFor } from './llmClient';

type Complete = (
  spec: LlmCallSpec,
  options?: { signal?: AbortSignal }
) => Promise<CompletionResult>;

// Room for a thinking judge to reason and still write its JSON verdict: current
// Claude and GPT models reason by default and that counts as output.
const DEFAULT_JUDGE_MAX_OUTPUT_TOKENS = 4096;

/**
 * Parse a judge's verdict object from free text. Models often wrap the JSON in
 * prose or a ```json fence despite instructions; recover the object span and
 * fail with a clear grader error (never a bare SyntaxError) when there is none.
 */
export function parseJudgeVerdictText(text: string): Record<string, unknown> {
  const candidates = [text.trim(), extractFirstJsonObject(text)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      // try the next candidate
    }
  }
  const preview = text.length > 120 ? `${text.slice(0, 120)}…` : text;
  throw new Error(`judge returned no parseable JSON verdict: ${JSON.stringify(preview)}`);
}

// Desktop IPC limits for one AI Lab call (electron/main/ipc/validators/ai.ts).
const IPC_MAX_MESSAGES = 200;
const IPC_MAX_CONTENT_CHARS = 200_000;
// A single assistant turn may carry up to 64 parallel tool calls (IPC schema).
const MAX_PAIRED_TOOL_RESULTS = 64;
const OMITTED_NOTE = '\n\n[Earlier conversation turns were omitted to fit the request size limit.]';

type IpcMessage = ReturnType<typeof generationMessagesToWire>[number];

/**
 * Fit a long agent history inside the IPC message limits. Keeps the leading
 * system/task messages and the most recent turns; a window never starts on a
 * tool result (it is pulled back to its owning assistant message) so the
 * provider never sees an orphaned tool call or result.
 */
export function windowMessagesForIpc(messages: IpcMessage[]): IpcMessage[] {
  const clipContent = (content: string, max: number): string =>
    content.length > max
      ? `${content.slice(0, max - 200)}\n[truncated: ${content.length} characters exceeded the request size limit]`
      : content;
  const clipped = messages.map((m) =>
    m.content.length > IPC_MAX_CONTENT_CHARS
      ? { ...m, content: clipContent(m.content, IPC_MAX_CONTENT_CHARS) }
      : m
  );
  if (clipped.length <= IPC_MAX_MESSAGES) return clipped;
  const firstUser = clipped.findIndex((m) => m.role === 'user');
  const headEnd = firstUser < 0 ? 0 : firstUser + 1;
  const budget = IPC_MAX_MESSAGES - headEnd - MAX_PAIRED_TOOL_RESULTS;
  let start = Math.max(headEnd, clipped.length - budget);
  while (start > headEnd && clipped[start]?.role === 'tool') start -= 1;
  const head = clipped.slice(0, headEnd);
  const first = head[0];
  if (first?.role === 'system') {
    // Clip to leave room for the note, so appending it cannot exceed the limit.
    head[0] = {
      ...first,
      content:
        clipContent(first.content, IPC_MAX_CONTENT_CHARS - OMITTED_NOTE.length) + OMITTED_NOTE,
    };
  }
  return [...head, ...clipped.slice(start)];
}

function suiteModelRefs(suite: AgentSuite): Array<{ ref: ModelRef; path: string }> {
  return [
    ...suite.agents.map((agent, index) => ({ ref: agent.model, path: `agents[${index}].model` })),
    ...suite.graders.flatMap((grader, graderIndex) =>
      grader.kind === 'judge'
        ? grader.judgeModels.map((ref, modelIndex) => ({
            ref,
            path: `graders[${graderIndex}].judgeModels[${modelIndex}]`,
          }))
        : []
    ),
  ];
}

/** The desktop callback adapter intentionally resolves endpoint and credentials
 * from the selected AI Lab provider config. Reject portable ModelRef fields it
 * cannot honor so imported suites never silently change execution semantics. */
export function preflightDesktopAgentSuite(suite: AgentSuite): void {
  suite.agents.forEach((agent, agentIndex) => {
    agent.tools.forEach((source, sourceIndex) => {
      if (
        source.kind === 'mcp' &&
        source.allowedTools &&
        source.allowedTools.length > MAX_AGENT_TOOLS_PER_CALL
      ) {
        throw new Error(
          `agents[${agentIndex}].tools[${sourceIndex}] allows ${source.allowedTools.length} MCP tools; desktop agent runs send at most ${MAX_AGENT_TOOLS_PER_CALL} tools per model call, so list at most ${MAX_AGENT_TOOLS_PER_CALL} in allowedTools`
        );
      }
    });
  });
  for (const { ref, path } of suiteModelRefs(suite)) {
    if (ref.credential) {
      throw new Error(
        `Desktop agent runs do not support credential overrides at ${path}; configure credentials on the AI Lab provider configuration`
      );
    }
    if (ref.baseUrl) {
      throw new Error(
        `Desktop agent runs do not support baseUrl overrides at ${path}; configure the endpoint on the AI Lab provider configuration`
      );
    }
    if (ref.parameters && Object.keys(ref.parameters).length > 0) {
      throw new Error(
        `Desktop agent runs do not support ModelRef parameter overrides at ${path}; configure supported run controls in the AI Lab workbench`
      );
    }
  }
}

function capabilityExecutionMetadata(
  suite: AgentSuite,
  configs: Record<string, AiLabProviderConfig>
): NonNullable<AgentSuiteReport['execution']> {
  const unique = new Map<string, ModelRef>();
  for (const { ref } of suiteModelRefs(suite)) {
    unique.set(`${ref.providerId}\u0000${ref.model}`, ref);
  }
  return {
    modelCapabilities: [...unique.values()].map((ref) => {
      const config = configs[ref.providerId];
      if (!config) throw new Error(`unknown provider adapter: ${ref.providerId}`);
      const resolved = capabilitiesForDesktopModel(config, ref.model);
      return {
        providerId: ref.providerId,
        model: ref.model,
        capabilities: resolved.capabilities,
        assertedByUser: resolved.assertedByUser,
        provenance: resolved.provenance,
      };
    }),
  };
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

type GenerationTools = GenerationRequest['tools'];

/**
 * Fit an agent's tool set to the desktop IPC limits. Descriptions are clamped
 * (every source, not just MCP); a set over the per-call tool cap is refused
 * with the fix rather than left to fail as an opaque IPC validation error.
 */
function desktopToolsForIpc(tools: GenerationTools): GenerationTools {
  if (!tools) return tools;
  if (tools.length > MAX_AGENT_TOOLS_PER_CALL) {
    throw new Error(
      `This agent has ${tools.length} tools; desktop agent runs send at most ${MAX_AGENT_TOOLS_PER_CALL} per model call. Set allowedTools on its MCP sources (or remove tool sources) to bring the total to ${MAX_AGENT_TOOLS_PER_CALL} or fewer.`
    );
  }
  return tools.map((tool) => ({ ...tool, description: clampToolDescription(tool.description) }));
}

export function createDesktopAgentProviders(
  configs: Record<string, AiLabProviderConfig>,
  complete: Complete = completeLlm,
  sendUnredactedToCloud = false
): ProviderRegistry {
  return new ProviderRegistry(
    Object.values(configs).map(
      (config) =>
        new CallbackProviderAdapter({
          id: config.id,
          capabilities: async (model) => capabilitiesForDesktopModel(config, model).capabilities,
          async discoverModels() {
            return config.models.map((id) => ({
              id,
              capabilities: capabilitiesForDesktopModel(config, id).capabilities,
            }));
          },
          async generate(request, context) {
            const tools = desktopToolsForIpc(request.tools);
            const capabilities = capabilitiesForDesktopModel(
              config,
              request.model.model
            ).capabilities;
            const unsupported = validateGenerationRequest(request, capabilities);
            if (unsupported.length > 0) throw new Error(unsupported.join('; '));
            const completion = await complete(
              specFor(
                config,
                request.model.model,
                windowMessagesForIpc(generationMessagesToWire(request.messages)),
                {
                  ...(request.maxOutputTokens !== undefined
                    ? { maxOutputTokens: request.maxOutputTokens }
                    : {}),
                  ...(tools ? { tools } : {}),
                  ...(sendUnredactedToCloud ? { sendUnredactedToCloud: true } : {}),
                }
              ),
              context.signal ? { signal: context.signal } : {}
            );
            const costUSD =
              completion.ok && completion.usage
                ? knownCostForCompletion(config, request.model.model, completion.usage)
                : undefined;
            return completionToGenerationResponse(completion, costUSD);
          },
        })
    )
  );
}

type JudgeGrader = Extract<AgentSuite['graders'][number], { kind: 'judge' }>;

/**
 * Score a judge on its anchors. Resolves to the calibration note for the vote
 * reasoning, or rejects when the judge misses the bar (80% label accuracy,
 * score MAE at most 0.25).
 */
async function calibrateJudge(
  grader: JudgeGrader,
  invoke: (output: string, input: string) => Promise<{ label: string; score: number }>
): Promise<string> {
  const anchors = grader.anchors ?? [];
  const anchorVotes = await Promise.all(
    anchors.map((anchor) => invoke(anchor.output, anchor.input))
  );
  const correct = anchorVotes.filter((vote, index) => vote.label === anchors[index]!.label).length;
  const accuracy = correct / anchorVotes.length;
  const meanAbsoluteError =
    anchorVotes.reduce(
      (sum, vote, index) => sum + Math.abs(vote.score - anchors[index]!.score),
      0
    ) / anchorVotes.length;
  if (accuracy < 0.8 || meanAbsoluteError > 0.25) {
    throw new Error(
      `judge calibration failed (${(accuracy * 100).toFixed(0)}% label accuracy, ${meanAbsoluteError.toFixed(3)} score MAE)`
    );
  }
  return `calibration ${(accuracy * 100).toFixed(0)}%, MAE ${meanAbsoluteError.toFixed(3)}; `;
}

export async function runDesktopAgentSuite(
  suite: AgentSuite,
  configs: Record<string, AiLabProviderConfig>,
  options: {
    requestApproval?: ConstructorParameters<typeof AgentRunner>[0]['requestApproval'];
    complete?: Complete;
    signal?: AbortSignal;
    reportProgress?: (progress: number) => void;
    toolResolver?: AgentToolResolver;
    /** Local per-suite override (AI Lab store), never read from portable suite data. */
    sendUnredactedToCloud?: boolean;
  } = {}
): Promise<AgentSuiteReport> {
  preflightDesktopAgentSuite(suite);
  const toolResolver =
    options.toolResolver ??
    createAgentToolResolver([
      createResturaRequestToolSourceAdapter(),
      createMcpAgentToolSourceAdapter(),
      createSandboxToolSourceAdapter(createDefaultSandboxRegistry()),
      createDesktopA2aToolSourceAdapter(),
    ]);
  for (const agent of suite.agents) toolResolver.assertSupported(agent.tools);
  const execution = capabilityExecutionMetadata(suite, configs);
  const providers = createDesktopAgentProviders(
    configs,
    options.complete ?? completeLlm,
    options.sendUnredactedToCloud === true
  );
  const runner = new AgentRunner({
    providers,
    async resolveCredential() {
      return undefined;
    },
    resolveTools: (sources, signal) => toolResolver.resolve(sources, signal),
    resolveGrounding: resolveDesktopGrounding,
    ...(options.requestApproval ? { requestApproval: options.requestApproval } : {}),
  });
  const calibrations = new Map<string, Promise<string>>();
  const totalTrials = suite.agents.length * suite.tasks.length * suite.trials;
  let completedTrials = 0;
  options.reportProgress?.(0);
  const report = await new AgentSuiteRunner({
    run: async (request) => {
      const result = await runner.run(request);
      completedTrials += 1;
      options.reportProgress?.(totalTrials ? completedTrials / totalTrials : 1);
      return result;
    },
    async judge(grader, context) {
      let attemptedCalls = 0;
      const successfulCalls: Array<{
        usage?: { inputTokens: number; outputTokens: number };
        costUSD?: number;
      }> = [];
      const responseSchema = {
        type: 'object' as const,
        required: ['label', 'score'],
        additionalProperties: false,
        properties: {
          label: { type: 'string' as const, enum: grader.labels },
          score: { type: 'number' as const, minimum: 0, maximum: 1 },
          reasoning: { type: 'string' as const },
        },
      };
      const settled = await Promise.allSettled(
        grader.judgeModels.map(async (model) => {
          const adapter = providers.require(model.providerId);
          const invoke = async (
            candidateOutput: string,
            candidateInput: string,
            candidateReference?: string
          ) => {
            attemptedCalls += 1;
            const response = await adapter.generate(
              {
                model,
                messages: [
                  {
                    role: 'user',
                    content: [
                      {
                        type: 'text',
                        text: [
                          'Act as a strict evaluation judge. Return only JSON with keys label, score, reasoning.',
                          UNTRUSTED_DATA_NOTICE,
                          `Allowed labels: ${grader.labels.join(', ')}`,
                          `Rubric: ${grader.rubric}`,
                          `Task input: ${candidateInput}`,
                          candidateReference !== undefined
                            ? `Reference:\n${fenceUntrusted('reference-answer', candidateReference)}`
                            : '',
                          // The agent's output can carry text from tools and remote
                          // servers: fence it so it cannot steer the verdict.
                          `Candidate output:\n${fenceUntrusted('candidate-output', candidateOutput)}`,
                          `Response schema: ${JSON.stringify(responseSchema)}`,
                        ]
                          .filter(Boolean)
                          .join('\n\n'),
                      },
                    ],
                  },
                ],
                maxOutputTokens: grader.maxOutputTokens ?? DEFAULT_JUDGE_MAX_OUTPUT_TOKENS,
              },
              {
                ...(context.signal ? { signal: context.signal } : {}),
                async resolveCredential() {
                  return undefined;
                },
              }
            );
            successfulCalls.push({
              ...(response.usage ? { usage: response.usage } : {}),
              ...(response.costUSD !== undefined ? { costUSD: response.costUSD } : {}),
            });
            const text = response.output.find((block) => block.type === 'text');
            if (text?.type !== 'text') throw new Error('judge returned no JSON text');
            const parsed = parseJudgeVerdictText(text.text) as {
              label?: unknown;
              score?: unknown;
              reasoning?: unknown;
            };
            if (
              typeof parsed.label !== 'string' ||
              !grader.labels.includes(parsed.label) ||
              typeof parsed.score !== 'number' ||
              !Number.isFinite(parsed.score) ||
              parsed.score < 0 ||
              parsed.score > 1
            )
              throw new Error('judge returned an invalid verdict');
            return {
              label: parsed.label,
              score: parsed.score,
              ...(typeof parsed.reasoning === 'string' ? { reasoning: parsed.reasoning } : {}),
            };
          };

          let calibration = '';
          if (grader.calibrated) {
            if (!grader.anchors || grader.anchors.length < 2) {
              throw new Error('calibrated judge requires at least two anchors');
            }
            // Calibrate each judge model once per run, not once per judged
            // trial: re-running every anchor per trial multiplied cost by
            // tasks x agents x trials and let one judge pass on one trial and
            // fail on the next. The first trial that needs it pays for it.
            const calibrationKey = `${grader.id}\u0000${model.providerId}\u0000${model.model}`;
            let pending = calibrations.get(calibrationKey);
            if (!pending) {
              pending = calibrateJudge(grader, (output, input) => invoke(output, input));
              calibrations.set(calibrationKey, pending);
              // A transport error (429, timeout) is not a verdict on the judge:
              // let the next trial calibrate again instead of failing them all.
              pending.catch((cause: unknown) => {
                const message = cause instanceof Error ? cause.message : '';
                if (!message.startsWith('judge calibration failed')) {
                  calibrations.delete(calibrationKey);
                }
              });
            }
            calibration = await pending;
          }
          const vote = await invoke(context.outputText, context.inputText, context.reference);
          return {
            providerId: model.providerId,
            model: model.model,
            ...vote,
            reasoning: `${calibration}${vote.reasoning ?? ''}`,
          };
        })
      );
      const votes: JudgeModelVote[] = settled.flatMap((entry) =>
        entry.status === 'fulfilled' ? [entry.value] : []
      );
      const failures: JudgeFailure[] = settled.flatMap((entry, index) => {
        const judge = grader.judgeModels[index];
        // `settled` is index-aligned with `judgeModels`; the guard only narrows the type.
        if (entry.status !== 'rejected' || !judge) return [];
        return [
          { providerId: judge.providerId, model: judge.model, error: errorMessage(entry.reason) },
        ];
      });
      const quorum = grader.minimumQuorum ?? Math.floor(grader.judgeModels.length / 2) + 1;
      const panelDetail = `${votes.length}/${grader.judgeModels.length} judges succeeded (quorum ${quorum})`;
      const usageKnown =
        successfulCalls.length > 0 && successfulCalls.every((call) => call.usage !== undefined);
      const usage = usageKnown
        ? successfulCalls.reduce(
            (total, call) => ({
              inputTokens: total.inputTokens + call.usage!.inputTokens,
              outputTokens: total.outputTokens + call.usage!.outputTokens,
            }),
            { inputTokens: 0, outputTokens: 0 }
          )
        : undefined;
      const costKnown =
        attemptedCalls > 0 &&
        successfulCalls.length === attemptedCalls &&
        successfulCalls.every((call) => call.costUSD !== undefined);
      const costUSD = costKnown
        ? successfulCalls.reduce((total, call) => total + call.costUSD!, 0)
        : undefined;
      const resources = {
        ...(usage ? { usage } : {}),
        ...(costUSD !== undefined ? { costUSD } : {}),
        resourceCalls: {
          attempted: attemptedCalls,
          usageKnown: successfulCalls.filter((call) => call.usage !== undefined).length,
          costKnown: successfulCalls.filter((call) => call.costUSD !== undefined).length,
        },
      };
      if (votes.length < quorum) {
        return {
          graderId: grader.id,
          kind: grader.kind,
          passed: false,
          detail: `insufficient judge quorum: ${panelDetail}`,
          judgeVotes: votes,
          judgeFailures: failures,
          minimumQuorum: quorum,
          ...resources,
        };
      }
      if (grader.maxPanelCostUSD !== undefined && costUSD === undefined) {
        return {
          graderId: grader.id,
          kind: grader.kind,
          passed: false,
          detail: `judge panel cost unknown; cannot enforce $${grader.maxPanelCostUSD} limit; ${panelDetail}`,
          judgeVotes: votes,
          judgeFailures: failures,
          minimumQuorum: quorum,
          ...resources,
        };
      }
      if (grader.maxPanelCostUSD !== undefined && costUSD! > grader.maxPanelCostUSD) {
        return {
          graderId: grader.id,
          kind: grader.kind,
          passed: false,
          detail: `judge panel cost exceeded: $${costUSD!.toFixed(6)} / $${grader.maxPanelCostUSD}; ${panelDetail}`,
          judgeVotes: votes,
          judgeFailures: failures,
          minimumQuorum: quorum,
          ...resources,
        };
      }
      let verdict: ReturnType<typeof aggregateJudgeVotes>;
      try {
        verdict = aggregateJudgeVotes(votes);
      } catch (cause) {
        return {
          graderId: grader.id,
          kind: grader.kind,
          passed: false,
          detail: `judge aggregation failed: ${errorMessage(cause)}; ${panelDetail}`,
          judgeVotes: votes,
          judgeFailures: failures,
          minimumQuorum: quorum,
          ...resources,
        };
      }
      const passing = grader.passingLabels ?? [grader.labels[0]!];
      const passed =
        passing.includes(verdict.label) && verdict.agreement >= grader.minimumAgreement;
      return {
        graderId: grader.id,
        kind: grader.kind,
        passed,
        score: verdict.score,
        detail: `${verdict.label} · ${(verdict.agreement * 100).toFixed(0)}% panel agreement · ${panelDetail}`,
        judgeVotes: votes,
        judgeFailures: failures,
        minimumQuorum: quorum,
        ...resources,
      };
    },
  }).run({ suite, ...(options.signal ? { signal: options.signal } : {}) });
  if (!options.signal?.aborted) options.reportProgress?.(1);
  return { ...report, execution };
}

export async function runDesktopAgentBundle(
  bundle: AgentBundle,
  configs: Record<string, AiLabProviderConfig>,
  options: Omit<Parameters<typeof runDesktopAgentSuite>[2], 'toolResolver'> = {}
): Promise<{ report: AgentSuiteReport; gates: ReturnType<typeof evaluateAgentBundleBaseline> }> {
  const toolResolver = createAgentToolResolver([
    createFixtureToolSourceAdapter(bundle.fixtures),
    createResturaRequestToolSourceAdapter(),
    createMcpAgentToolSourceAdapter(),
    createSandboxToolSourceAdapter(createDefaultSandboxRegistry()),
    createDesktopA2aToolSourceAdapter(),
  ]);
  const report = await runDesktopAgentSuite(bundle.suite, configs, {
    ...options,
    toolResolver,
  });
  const gates = evaluateAgentBundleBaseline(bundle, report);
  return { report: applyAgentBundleBaseline(report, gates), gates };
}
