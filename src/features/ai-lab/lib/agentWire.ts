// Fit an agent's model request to the desktop wire: the IPC tool limits, and
// effort / structured output in ChatRequestSpec terms.
import {
  clampToolDescription,
  type GenerationRequest,
  MAX_AGENT_TOOLS_PER_CALL,
} from '@shared/agent-lab';
import { wireSafeSchema } from '@shared/protocol/ai/judge-format';
import type { ReasoningEffort, ResponseSchema } from '@shared/protocol/ai/types';

type GenerationTools = GenerationRequest['tools'];

/**
 * Fit an agent's tool set to the desktop IPC limits. Descriptions are clamped
 * (every source, not just MCP); a set over the per-call tool cap is refused
 * with the fix rather than left to fail as an opaque IPC validation error.
 */
export function desktopToolsForIpc(tools: GenerationTools): GenerationTools {
  if (!tools) return tools;
  if (tools.length > MAX_AGENT_TOOLS_PER_CALL) {
    throw new Error(
      `This agent has ${tools.length} tools; desktop agent runs send at most ${MAX_AGENT_TOOLS_PER_CALL} per model call. Set allowedTools on its MCP sources (or remove tool sources) to bring the total to ${MAX_AGENT_TOOLS_PER_CALL} or fewer.`
    );
  }
  return tools.map((tool) => ({ ...tool, description: clampToolDescription(tool.description) }));
}

/** Agent effort and structured output, in the desktop wire's terms. */
export function wireControls(request: GenerationRequest): {
  effort?: ReasoningEffort;
  responseSchema?: ResponseSchema;
} {
  const effort = request.reasoning?.effort;
  return {
    // 'none' has no wire equivalent: leave the provider default.
    ...(effort && effort !== 'none' ? { effort } : {}),
    ...(request.structuredOutput
      ? {
          // Strict and bound-free so every schema route accepts it; the caller checks the reply.
          responseSchema: {
            name: 'agent_output',
            schema: wireSafeSchema(request.structuredOutput) as Record<string, unknown>,
          },
        }
      : {}),
  };
}
