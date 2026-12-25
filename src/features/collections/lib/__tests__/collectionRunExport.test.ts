import { describe, expect, it } from 'vitest';
import {
  collectionRunReport,
  renderCollectionRunHtml,
  renderCollectionRunJson,
  renderCollectionRunJUnit,
} from '../collectionRunExport';
import type { CollectionRunResult } from '../collectionRunner';

const run: CollectionRunResult = {
  id: 'run',
  collectionId: 'collection',
  collectionName: 'Collection',
  scopeName: 'Collection',
  startedAt: 0,
  durationMs: 10,
  iterations: 1,
  dataRows: 0,
  outcome: 'completed',
  summary: { total: 1, passed: 0, failed: 1, skipped: 0 },
  requests: [
    {
      itemId: 'request',
      itemName: 'Request',
      protocol: 'http',
      iteration: 0,
      status: 'failed',
      assertions: [],
      error: 'Bearer secret-value-12345678',
    },
  ],
};

describe('collection run exports', () => {
  it('redacts diagnostic errors in JSON and JUnit exports', () => {
    expect(renderCollectionRunJson(run)).not.toContain('secret-value-12345678');
    expect(renderCollectionRunJUnit(run)).not.toContain('secret-value-12345678');
  });

  it('represents skipped requests, assertion failures, fallbacks, and optional metrics safely', () => {
    const reportRun: CollectionRunResult = {
      ...run,
      collectionName: '<Collection>',
      scopeName: 'Scope & Name',
      requests: [
        {
          itemId: 'skipped',
          itemName: '<Skipped>',
          protocol: 'http',
          iteration: 0,
          status: 'skipped',
          assertions: [],
          skippedReason: 'Bearer skipped-secret-12345678',
        },
        {
          itemId: 'assertion-failure',
          itemName: 'Assertion failure',
          protocol: 'http',
          iteration: 0,
          status: 'failed',
          assertions: [
            {
              name: 'assertion',
              passed: false,
              error: 'Bearer assertion-secret-12345678',
            },
          ],
        },
        {
          itemId: 'fallback-failure',
          itemName: 'Fallback failure',
          protocol: 'http',
          iteration: 0,
          status: 'failed',
          assertions: [],
        },
        {
          itemId: 'success',
          itemName: 'Success',
          protocol: 'http',
          iteration: 0,
          status: 'success',
          assertions: [{ name: 'passed assertion', passed: true }],
        },
      ],
    };

    const report = collectionRunReport(reportRun);
    expect(report.requests[0]).toMatchObject({
      skippedReason: '[REDACTED]',
      error: undefined,
    });
    expect(report.requests[1]?.assertions[0]).toMatchObject({ error: '[REDACTED]' });

    const junit = renderCollectionRunJUnit(reportRun);
    expect(junit).toContain('<skipped/>');
    expect(junit).toContain('message="assertion: [REDACTED]"');
    expect(junit).toContain('message="Request failed"');

    const html = renderCollectionRunHtml(reportRun);
    expect(html).toContain('&lt;Skipped&gt;');
    expect(html).toContain('<td></td><td></td><td></td>');
    expect(html).not.toContain('skipped-secret-12345678');
  });

  it('JUnit marks a passed row whose only pm.tests were skipped as skipped (CLI parity)', () => {
    const skippedRun: CollectionRunResult = {
      ...run,
      summary: { total: 3, passed: 2, failed: 1, skipped: 0 },
      requests: [
        {
          itemId: 'todo',
          itemName: 'Todo',
          protocol: 'http',
          iteration: 0,
          status: 'success',
          assertions: [{ name: 'later', passed: true, skipped: true }],
        },
        {
          itemId: 'mixed',
          itemName: 'Mixed',
          protocol: 'http',
          iteration: 0,
          status: 'success',
          assertions: [
            { name: 'ok', passed: true },
            { name: 'later', passed: true, skipped: true },
          ],
        },
        {
          itemId: 'broken',
          itemName: 'Broken',
          protocol: 'http',
          iteration: 0,
          status: 'failed',
          error: 'HTTP 500',
          assertions: [{ name: 'later', passed: true, skipped: true }],
        },
      ],
    };
    const xml = renderCollectionRunJUnit(skippedRun);
    expect(xml).toContain(
      '<testcase name="Todo" classname="http" time="0.000"><skipped message="1 pm.test(s) skipped"/></testcase>'
    );
    expect(xml).toContain('<testcase name="Mixed" classname="http" time="0.000"/>');
    expect(xml).toContain(
      '<testcase name="Broken" classname="http" time="0.000"><failure message="HTTP 500"/></testcase>'
    );
    expect(xml).toContain('skipped="1"');
    expect(collectionRunReport(skippedRun).requests[0]!.assertions[0]).toMatchObject({
      skipped: true,
    });
  });

  it('names each failed test and contract check in the HTML Error column', () => {
    const [request] = run.requests;
    if (!request) throw new Error('no request');
    const { error: _error, ...rest } = request;
    const html = renderCollectionRunHtml({
      ...run,
      requests: [
        {
          ...rest,
          assertions: [
            { name: 'status is 200', passed: false, error: 'expected 404 to equal 200' },
            { name: 'has id', passed: true },
            { name: 'Contract: getPet', passed: false },
          ],
        },
      ],
    });
    expect(html).toContain(
      '<td>status is 200: expected 404 to equal 200; Contract: getPet: failed</td>'
    );
  });

  it('tells the iterations apart and says why a row without a test failed', () => {
    const [request] = run.requests;
    if (!request) throw new Error('no request');
    const { error: _error, ...rest } = request;
    const rows: CollectionRunResult = {
      ...run,
      iterations: 2,
      requests: [
        { ...rest, httpStatus: 404 },
        {
          ...rest,
          iteration: 1,
          assertions: [{ name: 'has id', passed: false, error: 'expected 1 to equal 2' }],
        },
      ],
    };
    const xml = renderCollectionRunJUnit(rows);
    expect(xml).toContain(
      'name="Request [iter 0]" classname="http" time="0.000"><failure message="HTTP 404"/>'
    );
    expect(xml).toContain('name="Request [iter 1]"');
    expect(xml).toContain('<failure message="has id: expected 1 to equal 2"/>');
    const html = renderCollectionRunHtml(rows);
    expect(html).toContain('<th>Iteration</th><th>Request</th>');
    expect(html).toContain('<tr><td>1</td><td>Request</td>');
    expect(html).toContain('<td>HTTP 404</td>');
  });
});
