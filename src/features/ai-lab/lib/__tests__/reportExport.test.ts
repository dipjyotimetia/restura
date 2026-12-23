import { describe, expect, it } from 'vitest';
import type { EvalRun } from '../../types';
import { runToCsv, runToJson, runToMarkdown } from '../reportExport';

const RUN: EvalRun = {
  id: 'run',
  evalConfigId: 'config',
  configName: 'Export suite',
  startedAt: 1,
  finishedAt: 2,
  status: 'done',
  totalCells: 3,
  cells: [
    {
      caseId: 'a',
      modelRef: { providerConfigId: 'p', model: 'alpha' },
      output: 'ok',
      ok: true,
      latencyMs: 10.6,
      cost: 0.01,
      scores: [
        { scorerId: 'exact', kind: 'exact-match', passed: true, score: 0.987 },
        { scorerId: 'contains', kind: 'contains', passed: false },
      ],
      passed: true,
    },
    {
      caseId: 'b',
      modelRef: { providerConfigId: 'p', model: 'alpha' },
      output: '',
      error: 'offline',
      ok: false,
      latencyMs: 20.2,
      cost: null,
      scores: [],
      passed: false,
    },
    {
      caseId: 'c',
      modelRef: { providerConfigId: 'p', model: 'beta' },
      output: 'raw',
      ok: true,
      latencyMs: 5,
      cost: 0,
      scores: [],
      passed: false,
      notEvaluated: true,
    },
  ],
};

describe('AI Lab report exports', () => {
  it('emits complete CSV rows for pass, failure, and unevaluated cells', () => {
    const csv = runToCsv(RUN);

    expect(csv).toContain('caseId,model,passed,notEvaluated,latencyMs,cost,scores,error');
    expect(csv).toContain('exact-match:pass(0.99) contains:fail');
    expect(csv).toContain('offline');
    expect(csv).toContain('c,beta,false,true,5,0');
  });

  it('pretty prints the complete run as JSON', () => {
    expect(JSON.parse(runToJson(RUN))).toEqual(RUN);
    expect(runToJson(RUN)).toContain('\n  "id": "run"');
  });

  it('summarizes only evaluated cells in Markdown and marks every verdict state', () => {
    const markdown = runToMarkdown(RUN);

    expect(markdown).toContain('| alpha | 50% (1/2) |');
    expect(markdown).not.toContain('| beta | 0% (0/0) |');
    expect(markdown).toContain('| a | alpha | ✓ | 11ms | exact-match:✓ contains:✗ |');
    expect(markdown).toContain('| b | alpha | ✗ | 20ms |  |');
    expect(markdown).toContain('| c | beta | — | 5ms |  |');
  });

  it('keeps a pipe or a line break in a name inside its Markdown cell', () => {
    const [first] = RUN.cells;
    const markdown = runToMarkdown({ ...RUN, cells: [{ ...first!, caseId: 'a|b\nc' }] });
    expect(markdown).toContain('| a\\|b c | alpha | ✓ |');
  });

  it('redacts tokens from http-exec outputs and bounds long outputs in every export format', () => {
    const tokenBody = '{"access_token":"live-access-token-123456","ok":true}';
    const run: EvalRun = {
      ...RUN,
      cells: [
        {
          caseId: 'exec',
          modelRef: { providerConfigId: 'p', model: 'alpha' },
          output: tokenBody,
          error: 'upstream echoed Bearer live-bearer-token-abcdef',
          ok: true,
          latencyMs: 1,
          cost: null,
          scores: [],
          passed: true,
          executed: { status: 200, latencyMs: 1, bodyExcerpt: tokenBody, ok: true },
        },
        {
          caseId: 'long',
          modelRef: { providerConfigId: 'p', model: 'alpha' },
          output: 'x'.repeat(50_000),
          ok: true,
          latencyMs: 1,
          cost: null,
          scores: [],
          passed: true,
        },
      ],
    };

    const json = runToJson(run);
    for (const exported of [json, runToCsv(run), runToMarkdown(run)]) {
      expect(exported).not.toContain('live-access-token-123456');
      expect(exported).not.toContain('live-bearer-token-abcdef');
    }
    expect(json).toContain('[REDACTED]');
    expect(json.length).toBeLessThan(20_000);
  });
});
