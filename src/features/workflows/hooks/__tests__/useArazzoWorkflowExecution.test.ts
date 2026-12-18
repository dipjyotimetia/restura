import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { executeArazzoWorkflow } from '@shared/arazzo/executor';
import { describe, expect, it, vi } from 'vitest';
import { parseArazzoImport } from '../../lib/arazzoIO';
import {
  ARAZZO_MESSAGE_STEPS_CLI_ONLY,
  createRendererArazzoDispatcher,
} from '../useArazzoWorkflowExecution';

vi.mock('@/features/registry/registry', () => ({ protocolRegistry: { get: () => undefined } }));

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const file = (name: string) => ({ name, text: readFileSync(join(FIXTURES, name), 'utf8') });

describe('renderer Arazzo dispatcher', () => {
  it('sends HTTP steps through the protocol adapter and fails message steps explicitly', async () => {
    const imported = parseArazzoImport(
      [
        file('cross-protocol.arazzo.yaml'),
        file('shop.openapi.yaml'),
        file('shop-events.asyncapi.yaml'),
      ],
      'c'
    );
    if (!imported.ok) throw new Error(imported.error);
    const runHttp = vi
      .fn()
      .mockResolvedValue({
        status: 201,
        headers: { 'content-type': 'application/json' },
        body: '{"orderId":"o-1"}',
      });
    const result = await executeArazzoWorkflow({
      document: imported.stored.document,
      sources: imported.stored.sources,
      workflowId: 'orderToShipment',
      inputs: { sku: 'S' },
      dispatcher: createRendererArazzoDispatcher(runHttp),
    });
    // Subscriptions open before the first step, so the run fails before any HTTP call.
    expect(result).toMatchObject({ status: 'failed', error: ARAZZO_MESSAGE_STEPS_CLI_ONLY });
    expect(runHttp).not.toHaveBeenCalled();
  });

  it('runs an HTTP-only workflow and maps the response', async () => {
    const dispatcher = createRendererArazzoDispatcher(
      vi
        .fn()
        .mockResolvedValue({ status: 200, headers: { 'set-cookie': ['a=1', 'b=2'] }, body: 'ok' })
    );
    const response = await dispatcher.http({
      workflowId: 'w',
      stepId: 's',
      method: 'post',
      url: 'https://api.test/x',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: new AbortController().signal,
    });
    expect(response).toEqual({
      statusCode: 200,
      headers: { 'set-cookie': 'a=1, b=2' },
      body: 'ok',
    });
    const failing = createRendererArazzoDispatcher(
      vi.fn().mockResolvedValue({ status: 0, headers: {}, body: 'blocked by SSRF guard' })
    );
    await expect(
      failing.http({
        workflowId: 'w',
        stepId: 's',
        method: 'GET',
        url: 'http://169.254.169.254/',
        headers: {},
        signal: new AbortController().signal,
      })
    ).rejects.toThrow('blocked by SSRF guard');
  });
});
