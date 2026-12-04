import { describe, expect, it } from 'vitest';
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import { exportWorkflow, parseWorkflowImport } from '../workflowIO';

const workflow: OwsStoredWorkflow = {
  id: 'orig-id',
  collectionId: 'col-a',
  document: {
    document: {
      dsl: '1.0.3',
      namespace: 'restura',
      name: 'my-flow',
      version: '1.0.0',
    },
    do: [{ seed: { set: { greeting: 'hello' } } }],
  },
  bindings: { version: 1, tasks: {} },
  layout: { version: 1, nodes: { '/do/0/seed': { x: 12, y: 34 } } },
  createdAt: 1,
  updatedAt: 2,
};

describe('workflowIO', () => {
  it('round-trips canonical OWS JSON, re-ids it, and rebinds the collection', () => {
    const json = exportWorkflow(workflow);
    const result = parseWorkflowImport(json, 'col-b');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.workflow.id).not.toBe('orig-id');
    expect(result.workflow.collectionId).toBe('col-b');
    expect(result.workflow.document.document.name).toBe('my-flow');
    expect(result.workflow.bindings).toEqual({ version: 1, tasks: {} });
    expect(result.workflow.layout).toEqual({ version: 1, nodes: {} });
    expect(JSON.parse(json)).toEqual(workflow.document);
  });

  it('round-trips a workflow with a call step through a bundle that carries bindings and layout', () => {
    const withCall: OwsStoredWorkflow = {
      ...workflow,
      document: {
        ...workflow.document,
        do: [
          {
            request: {
              call: 'http',
              with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
            },
          },
        ],
      },
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': { kind: 'saved-request', call: 'http', resourceId: 'Users/Get%20user' },
        },
      },
      layout: { version: 1, nodes: { '/do/0/request': { x: 1, y: 2 } } },
    };
    const result = parseWorkflowImport(exportWorkflow(withCall), 'col-b');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.workflow.collectionId).toBe('col-b');
    expect(result.workflow.bindings).toEqual(withCall.bindings);
    expect(result.workflow.layout).toEqual(withCall.layout);
    expect(result.workflow.document).toEqual(withCall.document);
  });

  it('rejects legacy workflow envelopes and YAML at the JSON-only parser boundary', () => {
    expect(
      parseWorkflowImport(JSON.stringify({ format: 'restura-workflow', workflow: {} }), 'col-c')
    ).toEqual(expect.objectContaining({ ok: false }));
    expect(parseWorkflowImport('document:\n  dsl: 1.0.3', 'col-c')).toEqual(
      expect.objectContaining({ ok: false })
    );
  });

  it('imports native OWS YAML but persists the normalized JSON model', () => {
    const result = parseWorkflowImport(
      `
document:
  dsl: 1.0.3
  namespace: restura
  name: yaml-flow
  version: 1.0.0
do:
  - seed:
      set:
        source: yaml
`,
      'col-c'
    );

    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        workflow: expect.objectContaining({
          document: expect.objectContaining({
            document: expect.objectContaining({ name: 'yaml-flow' }),
          }),
        }),
      })
    );
  });

  describe('bundle parsing', () => {
    const bundle = (over: Record<string, unknown>) =>
      JSON.stringify({
        format: 'restura-ows-bundle',
        version: 1,
        document: workflow.document,
        bindings: { version: 1, tasks: {} },
        ...over,
      });

    it('defaults a missing layout to an empty one', () => {
      const result = parseWorkflowImport(bundle({}), 'col-d');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.workflow.layout).toEqual({ version: 1, nodes: {} });
      expect(result.workflow.document.document.name).toBe('my-flow');
    });

    it('keeps a supplied layout', () => {
      const layout = { version: 1, nodes: { '/do/0/seed': { x: 5, y: 6 } } };
      const result = parseWorkflowImport(bundle({ layout }), 'col-d');
      expect(result.ok && result.workflow.layout).toEqual(layout);
    });

    it('rejects an unsupported bundle version with a clear message', () => {
      expect(parseWorkflowImport(bundle({ version: 2 }), 'col-d')).toEqual({
        ok: false,
        error: 'Unsupported workflow bundle version.',
      });
    });

    it('treats JSON with another or missing format as a plain document (and rejects it)', () => {
      expect(parseWorkflowImport(bundle({ format: 'other' }), 'c').ok).toBe(false);
      expect(parseWorkflowImport(JSON.stringify({ version: 1 }), 'c').ok).toBe(false);
    });

    it('rejects non-object JSON (null, number, string) without throwing', () => {
      for (const text of ['null', '42', '"hi"', '[]']) {
        expect(parseWorkflowImport(text, 'c').ok).toBe(false);
      }
    });

    it('rejects empty and non-JSON, non-YAML garbage with an error message', () => {
      const result = parseWorkflowImport('', 'c');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    });
  });

  it('rejects a call without a strict task-path binding', () => {
    const result = parseWorkflowImport(
      JSON.stringify({
        ...workflow.document,
        do: [
          {
            request: {
              call: 'http',
              with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
            },
          },
        ],
      }),
      'col-c'
    );

    expect(result).toEqual(expect.objectContaining({ ok: false }));
  });
});
