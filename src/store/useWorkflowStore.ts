import type { OwsBindings, OwsLayout } from '@shared/ows/bindings';
import { validateOwsArtifactBindings } from '@shared/ows/bindings';
import {
  normalizeOwsWorkflow,
  type OwsWorkflow,
  validateOwsProfile,
} from '@shared/ows/workflow-profile';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '@/lib/shared/persistence/createPersistedStore';
import { saveRejectedSideRow } from '@/lib/shared/persistence/sideRows';

/**
 * The renderer's workflow record intentionally contains only portable OWS
 * semantics plus Restura-owned references and presentation metadata. The
 * document is executable; bindings and layout are not.
 */
export interface OwsStoredWorkflow {
  id: string;
  collectionId: string;
  /** Portable artifact directory id when this workflow was loaded from disk. */
  workspaceId?: string;
  document: OwsWorkflow;
  bindings: OwsBindings;
  layout: OwsLayout;
  createdAt: number;
  updatedAt: number;
}

interface WorkflowState {
  workflows: OwsStoredWorkflow[];

  addWorkflow: (workflow: OwsStoredWorkflow) => void;
  /** `name` is the id-like name, made from the title when the caller has none. */
  renameWorkflow: (id: string, title: string, name?: string) => void;
  updateWorkflowArtifacts: (
    id: string,
    document: OwsWorkflow,
    bindings: OwsBindings,
    layout: OwsLayout
  ) => void;
  removeWorkflow: (id: string) => void;
  removeWorkflowsByCollectionId: (collectionId: string) => void;
  getWorkflowById: (id: string) => OwsStoredWorkflow | undefined;
  getWorkflowsByCollectionId: (collectionId: string) => OwsStoredWorkflow[];
  createNewWorkflow: (title: string, collectionId: string, name?: string) => OwsStoredWorkflow;
}

/** Slug a user-entered workflow name the way the store persists it. */
export function normalizeWorkflowName(name: string): string {
  const normalized = name
    .trim()
    // An accented letter is kept as its plain one.
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'workflow';
}

/** What the app calls a workflow: its title, or its name when it has none. */
export function workflowTitle({ document }: Pick<OwsStoredWorkflow, 'document'>): string {
  return document.document.title?.trim() || document.document.name;
}

/** `document` under another title. A title that only repeats the name is left out. */
export function withWorkflowTitle(
  document: OwsWorkflow,
  title: string,
  name = normalizeWorkflowName(title)
): OwsWorkflow {
  const { title: _old, ...metadata } = document.document;
  const next = title.trim();
  return {
    ...document,
    document: { ...metadata, name, ...(next && next !== name ? { title: next } : {}) },
  } as OwsWorkflow;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateLayout(layout: unknown): asserts layout is OwsLayout {
  if (!isRecord(layout) || layout.version !== 1 || !isRecord(layout.nodes)) {
    throw new Error('OWS layout must be a version 1 non-semantic layout document.');
  }
  for (const position of Object.values(layout.nodes)) {
    if (
      !isRecord(position) ||
      typeof position.x !== 'number' ||
      !Number.isFinite(position.x) ||
      typeof position.y !== 'number' ||
      !Number.isFinite(position.y)
    ) {
      throw new Error('OWS layout node positions must be finite numbers.');
    }
  }
}

/** Validate every persisted artifact together so a document can never be saved with stale bindings. */
export function normalizeOwsWorkflowArtifacts(
  document: OwsWorkflow,
  bindings: OwsBindings,
  layout: OwsLayout
): Pick<OwsStoredWorkflow, 'document' | 'bindings' | 'layout'> {
  const normalized = normalizeOwsWorkflow(document);
  const profile = validateOwsProfile(normalized);
  if (!profile.ok) {
    throw new Error(
      `Workflow is outside Restura's executable profile: ${profile.issues[0]?.message ?? 'invalid profile'}`
    );
  }
  const bindingsValidation = validateOwsArtifactBindings(normalized, bindings);
  if (!bindingsValidation.ok) {
    throw new Error(bindingsValidation.issues[0]?.message ?? 'Invalid workflow bindings artifact.');
  }
  validateLayout(layout);

  return { document: normalized, bindings, layout };
}

function createDocument(title: string, name?: string): OwsWorkflow {
  const document: OwsWorkflow = {
    document: { dsl: '1.0.3', namespace: 'restura', name: 'workflow', version: '1.0.0' },
    // OWS requires a task list entry. A zero-duration wait is a bounded no-op
    // and replaces the old persisted synthetic graph start/end nodes.
    do: [{ initialize: { wait: { milliseconds: 0 } } }],
  };
  return withWorkflowTitle(document, title, name);
}

type StoredWorkflowParse =
  { ok: true; workflow: OwsStoredWorkflow } | { ok: false; reason: string };

function parseStoredWorkflow(value: unknown): StoredWorkflowParse {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.collectionId !== 'string') {
    return { ok: false, reason: 'missing id or collectionId' };
  }
  if (typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') {
    return { ok: false, reason: 'missing createdAt or updatedAt' };
  }
  try {
    const artifacts = normalizeOwsWorkflowArtifacts(
      value.document as OwsWorkflow,
      value.bindings as OwsBindings,
      value.layout as OwsLayout
    );
    return {
      ok: true,
      workflow: {
        id: value.id,
        collectionId: value.collectionId,
        ...(typeof value.workspaceId === 'string' ? { workspaceId: value.workspaceId } : {}),
        ...artifacts,
        createdAt: value.createdAt,
        updatedAt: value.updatedAt,
      },
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function toStoredWorkflow(value: unknown): OwsStoredWorkflow | undefined {
  const parsed = parseStoredWorkflow(value);
  return parsed.ok ? parsed.workflow : undefined;
}

const WORKFLOW_STORE = 'workflows';
const WORKFLOW_PERSIST_NAME = 'workflow-storage';
const WORKFLOW_VERSION = 4;
/**
 * Prefix of the side rows holding workflows rejected on hydration. They are
 * stored in the store's own table, with the same protection as the live row
 * (encrypted where the live row is), not in the plaintext `metadata`
 * quarantine: workflow documents are user content. One row per distinct set
 * of rejects (content-addressed, capped; see persistence/sideRows), so a later
 * rejection never overwrites an earlier backup. `__invalid-` marks it as a
 * quarantine row for backups.
 */
export const INVALID_WORKFLOWS_PREFIX = `${WORKFLOW_PERSIST_NAME}__invalid-`;

/**
 * Hydrate persisted workflows record by record. Records that are not complete
 * OWS artifacts are not loaded (the app never transforms legacy graphs), but
 * they are set aside first (INVALID_WORKFLOWS_PREFIX): the next persist write
 * drops them from the live row, so that copy is the only recoverable one.
 */
export function hydratePersistedWorkflows(persisted: unknown): OwsStoredWorkflow[] {
  const raw = isRecord(persisted) && Array.isArray(persisted.workflows) ? persisted.workflows : [];
  const workflows: OwsStoredWorkflow[] = [];
  const rejected: unknown[] = [];
  const reasons: string[] = [];
  for (const record of raw) {
    const parsed = parseStoredWorkflow(record);
    if (parsed.ok) {
      workflows.push(parsed.workflow);
    } else {
      rejected.push(record);
      const id = isRecord(record) && typeof record.id === 'string' ? record.id : '?';
      reasons.push(`${id}: ${parsed.reason}`);
    }
  }
  if (rejected.length > 0) {
    console.warn(
      `[workflows] set aside ${rejected.length} invalid persisted workflow(s) in a ${INVALID_WORKFLOWS_PREFIX}<hash> side row`
    );
    // Not through the persist adapter: that would broadcast a row peers cannot rehydrate.
    void saveRejectedSideRow(WORKFLOW_STORE, INVALID_WORKFLOWS_PREFIX, {
      state: {
        workflows: rejected,
        reason: `invalid workflow record(s): ${reasons.slice(0, 5).join('; ')}`,
      },
      version: WORKFLOW_VERSION,
    });
  }
  return workflows;
}

export const useWorkflowStore = create<WorkflowState>()(
  persist(
    (set, get) => ({
      workflows: [],
      addWorkflow: (workflow) => {
        const normalized = toStoredWorkflow(workflow);
        if (!normalized) throw new Error('Invalid workflow artifact.');
        set((state) => ({ workflows: [...state.workflows, normalized] }));
      },
      renameWorkflow: (id, title, name) =>
        set((state) => ({
          workflows: state.workflows.map((workflow) => {
            if (workflow.id !== id) return workflow;
            const document = withWorkflowTitle(workflow.document, title, name);
            return {
              ...workflow,
              ...normalizeOwsWorkflowArtifacts(document, workflow.bindings, workflow.layout),
              updatedAt: Date.now(),
            };
          }),
        })),
      updateWorkflowArtifacts: (id, document, bindings, layout) => {
        const artifacts = normalizeOwsWorkflowArtifacts(document, bindings, layout);
        set((state) => ({
          workflows: state.workflows.map((workflow) =>
            workflow.id === id ? { ...workflow, ...artifacts, updatedAt: Date.now() } : workflow
          ),
        }));
      },
      removeWorkflow: (id) =>
        set((state) => ({ workflows: state.workflows.filter((workflow) => workflow.id !== id) })),
      removeWorkflowsByCollectionId: (collectionId) =>
        set((state) => ({
          workflows: state.workflows.filter((workflow) => workflow.collectionId !== collectionId),
        })),
      getWorkflowById: (id) => get().workflows.find((workflow) => workflow.id === id),
      getWorkflowsByCollectionId: (collectionId) =>
        get().workflows.filter((workflow) => workflow.collectionId === collectionId),
      createNewWorkflow: (title, collectionId, name) => {
        const now = Date.now();
        const bindings: OwsBindings = { version: 1, tasks: {} };
        const layout: OwsLayout = { version: 1, nodes: {} };
        return {
          id: uuidv4(),
          collectionId,
          ...normalizeOwsWorkflowArtifacts(createDocument(title, name), bindings, layout),
          createdAt: now,
          updatedAt: now,
        };
      },
    }),
    {
      ...createPersistedStore<WorkflowState>({
        store: WORKFLOW_STORE,
        persistName: WORKFLOW_PERSIST_NAME,
        version: WORKFLOW_VERSION,
        steps: [],
        partialize: (state) => ({ workflows: state.workflows }),
      }),
      // Replaces the factory's whole-row merge: validation is per record,
      // so one bad workflow never discards the rest. Rejected records are
      // set aside inside hydratePersistedWorkflows.
      merge: (persisted, current) => ({
        ...current,
        workflows: hydratePersistedWorkflows(persisted),
      }),
    }
  )
);

// Another tab's write to this row is re-read here instead of latching it stale.
syncPersistedStoreAcrossTabs(useWorkflowStore);
