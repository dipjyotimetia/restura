// Desktop model port for the MCP tool-use bench: one AI Lab provider + model,
// called through the AI Lab complete path (secret check and SSRF pinning in main).
import type { ToolUseBenchModel } from '@shared/ai-lab/mcpToolUseBench';
import { completeLlm, specFor } from '@/features/ai-lab/lib/llmClient';
import type { AiLabProviderConfig } from '@/features/ai-lab/types';

/** Room for reasoning models to think before they answer. */
const PROBE_OUTPUT_TOKENS = 8_192;
const SELECT_OUTPUT_TOKENS = 4_096;

export function desktopToolUseModel(cfg: AiLabProviderConfig, model: string): ToolUseBenchModel {
  return {
    complete(request, signal) {
      const spec = specFor(
        cfg,
        model,
        [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
        {
          maxOutputTokens: request.tools ? SELECT_OUTPUT_TOKENS : PROBE_OUTPUT_TOKENS,
          ...(request.tools ? { tools: request.tools } : {}),
          ...(request.responseSchema ? { responseSchema: request.responseSchema } : {}),
        }
      );
      return completeLlm(spec, signal ? { signal } : {});
    },
  };
}
