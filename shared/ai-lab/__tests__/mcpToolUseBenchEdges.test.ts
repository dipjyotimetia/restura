import { describe, expect, it, vi } from 'vitest';
import type { CompletionResult } from '../../protocol/ai/types';
import {
  benchToolsFor,
  generateToolUseProbes,
  scoreToolUse,
  type ToolUseBenchRequest,
} from '../mcpToolUseBench';

const ok = (extra: Partial<CompletionResult> = {}): CompletionResult => ({
  ok: true,
  text: '',
  toolCalls: [],
  ...extra,
});

describe('mcpToolUseBench edges', () => {
  it('names a tool with an empty name by its position', () => {
    const { tools } = benchToolsFor([{ name: '' }, { name: 'ok' }]);
    expect(tools.map((t) => t.name)).toEqual(['tool_0', 'ok']);
  });

  it('describes a tool with no description or parameters plainly', async () => {
    const complete = vi.fn(async (_req: ToolUseBenchRequest) =>
      ok({ text: JSON.stringify({ probes: [{ tool: 'ping', request: 'Are you up?' }] }) })
    );
    await generateToolUseProbes({ complete }, [
      { name: 'ping' },
      { name: 'list', inputSchema: { type: 'object', properties: 'odd' } },
    ]);
    const prompt = complete.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain('- ping: (no description)\n');
    expect(prompt).toContain('- list: (no description)\n');
  });

  it('scores a tool with no schema as unchecked and reports a non-Error throw', async () => {
    let n = 0;
    const complete = vi.fn(async () => {
      n += 1;
      if (n === 1) return ok({ toolCalls: [{ id: '1', name: 'ping', input: '' }] });
      throw 'offline';
    });
    const report = await scoreToolUse(
      { complete },
      [{ name: 'ping' }],
      [
        { tool: 'ping', request: 'a' },
        { tool: 'ping', request: 'b' },
      ],
      { concurrency: 1 }
    );
    expect(report.results[0]).toMatchObject({ outcome: 'correct', args: 'valid' });
    expect(report.results[1]).toMatchObject({ outcome: 'error', error: 'offline' });
  });
});
