import { join } from 'node:path';
import { FIXTURES } from '@shared/arazzo/__tests__/helpers';
import { describe, expect, it, vi } from 'vitest';
import type { ArazzoRunOutcome } from '../../runner/arazzoRunner';
import { parsePairs } from '../brokerAuthFlags';
import { type ArazzoWorkflowCommandDependencies, executeArazzoWorkflowCommand } from '../workflow';

function outcome(partial: Partial<ArazzoRunOutcome>): ArazzoRunOutcome {
  return { loaded: {} as ArazzoRunOutcome['loaded'], issues: [], ...partial };
}

function dependencies(
  result: ArazzoRunOutcome
): ArazzoWorkflowCommandDependencies & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    runArazzoWorkflow: vi.fn().mockResolvedValue(result),
    buildReporters: vi.fn().mockReturnValue({ onEnd: () => {} }),
    readInput: vi.fn().mockResolvedValue({ sku: 'A' }),
    writeOutputs: vi.fn().mockResolvedValue(undefined),
    log: (line) => lines.push(line),
  };
}

const base = { timeout: '2000', allowLocalhost: true };

describe('restura workflow run <arazzo-file>', () => {
  it('passes inputs, overrides and reporters to the runner and exits 0 on success', async () => {
    const deps = dependencies(
      outcome({ execution: { status: 'success', workflowId: 'w', steps: [], outputs: { id: 1 } } })
    );
    const code = await executeArazzoWorkflowCommand(
      'flow.arazzo.yaml',
      'w',
      {
        ...base,
        input: 'in.yaml',
        server: ['api=http://localhost:1', 'events.kafka=kafka://localhost:9092'],
        source: ['api=./api.yaml'],
        reporter: 'json',
        output: 'r.json',
        outputs: 'out.json',
      },
      deps
    );
    expect(code).toBe(0);
    expect(deps.runArazzoWorkflow).toHaveBeenCalledWith(
      'flow.arazzo.yaml',
      expect.objectContaining({
        workflowId: 'w',
        inputs: { sku: 'A' },
        serverOverrides: { api: 'http://localhost:1', 'events.kafka': 'kafka://localhost:9092' },
        sourceOverrides: { api: './api.yaml' },
        timeoutMs: 2000,
        allowLocalhost: true,
      })
    );
    expect(deps.buildReporters).toHaveBeenCalledWith({ reporter: 'json', output: 'r.json' });
    expect(deps.writeOutputs).toHaveBeenCalledWith('out.json', '{\n  "id": 1\n}\n');
  });

  it('exits 1 when the workflow fails', async () => {
    const deps = dependencies(
      outcome({
        execution: {
          status: 'failed',
          workflowId: 'w',
          steps: [],
          outputs: {},
          error: 'Step x failed',
        },
      })
    );
    expect(await executeArazzoWorkflowCommand('f.yaml', 'w', base, deps)).toBe(1);
    expect(deps.lines.join('\n')).toContain('Step x failed');
  });

  it('exits 2 and prints every blocking issue when validation stops the run', async () => {
    const deps = dependencies(
      outcome({
        issues: [
          {
            severity: 'error',
            code: 'unsupported-xpath',
            path: '/workflows/0/steps/0',
            message: 'XPath criteria are not supported.',
            workflowId: 'w',
          },
        ],
      })
    );
    expect(await executeArazzoWorkflowCommand('f.yaml', 'w', base, deps)).toBe(2);
    expect(deps.lines.join('\n')).toMatch(
      /unsupported-xpath \[w\] \/workflows\/0\/steps\/0: XPath/
    );
  });

  it('passes --broker-auth and --broker-tls to the runner', async () => {
    const deps = dependencies(
      outcome({ execution: { status: 'success', workflowId: 'w', steps: [], outputs: {} } })
    );
    await executeArazzoWorkflowCommand(
      'flow.arazzo.yaml',
      'w',
      {
        ...base,
        brokerAuth: ['events.kafka=oauthbearer:KAFKA_TOKEN'],
        brokerTls: ['events.kafka=ca=ca.pem'],
      },
      deps
    );
    expect(deps.runArazzoWorkflow).toHaveBeenCalledWith(
      'flow.arazzo.yaml',
      expect.objectContaining({
        brokerLogins: { 'events.kafka': { mechanism: 'OAUTHBEARER', passwordEnv: 'KAFKA_TOKEN' } },
        brokerTls: { 'events.kafka': { caPath: 'ca.pem' } },
      })
    );
  });

  it('rejects malformed flags and non-object inputs', async () => {
    expect(() => parsePairs('--server', ['nope'])).toThrow(/expects name=value/);
    const deps = dependencies(outcome({}));
    deps.readInput = vi.fn().mockResolvedValue([1, 2]);
    await expect(
      executeArazzoWorkflowCommand('f.yaml', 'w', { ...base, input: 'x' }, deps)
    ).rejects.toThrow(/JSON or YAML object/);
  });

  it('reads a real fixture end to end up to validation', async () => {
    const deps = dependencies(outcome({}));
    const { runArazzoWorkflow } = await import('../../runner/arazzoRunner');
    deps.runArazzoWorkflow = runArazzoWorkflow;
    const code = await executeArazzoWorkflowCommand(
      join(FIXTURES, 'pet-coupons.arazzo.yaml'),
      'apply-coupon',
      base,
      deps
    );
    expect(code).toBe(2);
    expect(deps.lines.join('\n')).toContain('missing-path-parameter');
  });
});
