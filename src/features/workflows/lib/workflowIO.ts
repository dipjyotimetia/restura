/** OWS-only Flow import/export. Legacy Restura graph envelopes are rejected. */

import type { OwsBindings, OwsLayout } from '@shared/ows/bindings';
import { parseOwsWorkflowImport, serializeOwsWorkflowJson } from '@shared/ows/workflow-profile';
import { v4 as uuidv4 } from 'uuid';
import { normalizeOwsWorkflowArtifacts, type OwsStoredWorkflow } from '@/store/useWorkflowStore';

export type WorkflowImportResult =
  | { ok: true; workflow: OwsStoredWorkflow }
  | { ok: false; error: string };

/**
 * Portable UI export is exactly the canonical OWS JSON document. Bindings and
 * layout are separate workspace artifacts, never executable OWS extensions.
 */
export function exportWorkflow(workflow: OwsStoredWorkflow): string {
  if (Object.keys(workflow.bindings.tasks).length === 0) {
    return serializeOwsWorkflowJson(workflow.document);
  }
  // A document with call steps is not admissible without its typed bindings,
  // so export a bundle that carries them (and the non-semantic layout) too.
  return JSON.stringify(
    {
      format: BUNDLE_FORMAT,
      version: 1,
      document: JSON.parse(serializeOwsWorkflowJson(workflow.document)) as unknown,
      bindings: workflow.bindings,
      layout: workflow.layout,
    },
    null,
    2
  );
}

const BUNDLE_FORMAT = 'restura-ows-bundle';

function parseBundle(
  json: string
): { document: string; bindings: unknown; layout: unknown } | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null; // not JSON (e.g. YAML): a plain OWS document
  }
  if (typeof value !== 'object' || value === null) return null;
  const bundle = value as Record<string, unknown>;
  if (bundle.format !== BUNDLE_FORMAT) return null;
  if (bundle.version !== 1) throw new Error('Unsupported workflow bundle version.');
  return {
    document: JSON.stringify(bundle.document),
    bindings: bundle.bindings,
    layout: bundle.layout ?? { version: 1, nodes: {} },
  };
}

export function parseWorkflowImport(json: string, collectionId: string): WorkflowImportResult {
  try {
    // YAML is accepted only as an import convenience. Persistence is JSON,
    // and the Node workspace/CLI boundaries normalize canonical artifacts with the SDK.
    // A document containing calls needs its separate typed bindings artifact
    // before it can be admitted to the executable store.
    const bundle = parseBundle(json);
    const document = parseOwsWorkflowImport(bundle ? bundle.document : json);
    const artifacts = normalizeOwsWorkflowArtifacts(
      document,
      bundle ? (bundle.bindings as OwsBindings) : { version: 1, tasks: {} },
      bundle ? (bundle.layout as OwsLayout) : { version: 1, nodes: {} }
    );
    const now = Date.now();
    return {
      ok: true,
      workflow: {
        id: uuidv4(),
        collectionId,
        ...artifacts,
        createdAt: now,
        updatedAt: now,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Invalid workflow artifact.',
    };
  }
}
