import type { Fetcher } from '@shared/protocol/types';
import { executeAiChat } from './ai-proxy';
import type { ProviderRouteContext } from './provider-routes';
import type {
  ChatRequestSpec,
  ChatToolCall,
  CompletionResult,
  ReasoningBlock,
  StopReason,
  Usage,
} from './types';

type SecretResolver = (handleId: string) => Promise<string | undefined>;

/**
 * Drain {@link executeAiChat} to completion and return a single
 * {@link CompletionResult}. This is the non-streaming path the eval runner and
 * the LLM-as-judge scorer use: an eval over datasets × models × scorers wants
 * the final text + usage per cell, not per-token UI updates — and pushing
 * hundreds of cells through the per-chunk IPC event channel would be a lot of
 * traffic for no benefit.
 *
 * The same provider routing, decoding, SSRF/secret resolution, and abort
 * handling as the streaming path apply — this only changes how events are
 * consumed (accumulated here instead of emitted to the renderer).
 */
export async function runToCompletion(
  spec: ChatRequestSpec,
  fetcher: Fetcher,
  secretResolver: SecretResolver,
  routeContext: ProviderRouteContext = {}
): Promise<CompletionResult> {
  let text = '';
  let usage: Usage | undefined;
  const toolCalls: ChatToolCall[] = [];
  let error: CompletionResult['error'];
  let stopReason: StopReason | undefined;
  const reasoning: ReasoningBlock[] = [];

  for await (const ev of executeAiChat(spec, fetcher, secretResolver, routeContext)) {
    switch (ev.type) {
      case 'delta':
        text += ev.text;
        break;
      case 'tool_call':
        toolCalls.push({
          id: ev.id,
          name: ev.name,
          input: ev.input,
          ...(ev.thoughtSignature ? { thoughtSignature: ev.thoughtSignature } : {}),
        });
        break;
      case 'usage':
        usage = ev.usage;
        break;
      case 'error':
        // Keep the first error; the orchestrator emits at most one before `done`.
        if (!error) {
          const { type: _type, ...failure } = ev;
          error = failure;
        }
        break;
      case 'stop':
        stopReason = ev.reason;
        break;
      case 'reasoning':
        reasoning.push(ev.block);
        break;
      case 'done':
        break;
    }
  }

  return {
    ok: !error,
    text,
    toolCalls,
    ...(usage ? { usage } : {}),
    ...(error ? { error } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(reasoning.length > 0 ? { reasoning } : {}),
  };
}
