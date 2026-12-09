import type { SyncFileConflict } from '@shared/sync/engine';
import type { BlankedSecrets, ReconcileConflict } from '@shared/sync/engine-reconcile';
import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import { create } from 'zustand';

/**
 * Bucket sync bindings (ADR 0047, phase 4). Only non-secret metadata lives
 * here and is persisted: endpoint, bucket, prefix, access key id, encrypt
 * flag, last sync. Secret keys, session tokens and passphrases are never in
 * this store: desktop keeps them as main-owned handles, web holds them in
 * memory for the session (`src/features/sync/s3SyncService.ts`).
 * Binding metadata is persisted by the service in its own Dexie database
 * (`src/features/sync/syncBaseDb.ts`) on web, and by main on desktop.
 */
export interface SyncRuntimeState {
  busy: boolean;
  error?: string;
  conflicts?: SyncFileConflict[];
  /** A pull that would change items holding local secrets: keep or take each. */
  secretConflicts?: ReconcileConflict[];
}

/** Which bucket sync dialog is open: bind/manage one collection, or pull a new one. */
export type SyncDialogTarget = { mode: 'collection'; collectionId: string } | { mode: 'pull' };

interface SyncStore {
  dialog: SyncDialogTarget | null;
  openDialog: (target: SyncDialogTarget | null) => void;
  bindings: Record<string, S3SyncBindingInfo>;
  runtime: Record<string, SyncRuntimeState>;
  setBinding: (binding: S3SyncBindingInfo) => void;
  replaceBindings: (bindings: S3SyncBindingInfo[]) => void;
  removeBinding: (collectionId: string) => void;
  setRuntime: (collectionId: string, state: SyncRuntimeState) => void;
  /** Secret slots left blank by "take remote"; shown until the user dismisses them. */
  blankedSecrets: Record<string, BlankedSecrets[]>;
  /** Merges entries, deduped by item id and field. */
  addBlankedSecrets: (collectionId: string, entries: BlankedSecrets[]) => void;
  /** Hydration: merges the persisted notices (see `syncBaseDb.ts`) into memory. */
  mergeBlankedSecrets: (persisted: Record<string, BlankedSecrets[]>) => void;
  dismissBlankedSecrets: (collectionId: string) => void;
}

/** One entry per node (kind + item id), each field listed once, first-seen order. */
function mergeBlanked(current: BlankedSecrets[], added: BlankedSecrets[]): BlankedSecrets[] {
  const merged = current.map((entry) => ({ ...entry, fields: [...entry.fields] }));
  for (const entry of added) {
    const existing = merged.find((e) => e.kind === entry.kind && e.itemId === entry.itemId);
    if (!existing) {
      merged.push({ ...entry, fields: [...new Set(entry.fields)] });
      continue;
    }
    existing.label = entry.label;
    for (const field of entry.fields) {
      if (!existing.fields.includes(field)) existing.fields.push(field);
    }
  }
  return merged;
}

export const useSyncStore = create<SyncStore>()((set) => ({
  dialog: null,
  openDialog: (dialog) => set({ dialog }),
  bindings: {},
  runtime: {},
  setBinding: (binding) =>
    set((s) => ({ bindings: { ...s.bindings, [binding.collectionId]: binding } })),
  replaceBindings: (bindings) =>
    set({ bindings: Object.fromEntries(bindings.map((b) => [b.collectionId, b])) }),
  removeBinding: (collectionId) =>
    set((s) => {
      const { [collectionId]: _b, ...bindings } = s.bindings;
      const { [collectionId]: _r, ...runtime } = s.runtime;
      return { bindings, runtime };
    }),
  setRuntime: (collectionId, state) =>
    set((s) => ({ runtime: { ...s.runtime, [collectionId]: state } })),
  blankedSecrets: {},
  addBlankedSecrets: (collectionId, entries) =>
    set((s) =>
      entries.length === 0
        ? s
        : {
            blankedSecrets: {
              ...s.blankedSecrets,
              [collectionId]: mergeBlanked(s.blankedSecrets[collectionId] ?? [], entries),
            },
          }
    ),
  mergeBlankedSecrets: (persisted) =>
    set((s) => {
      const merged = { ...s.blankedSecrets };
      for (const [collectionId, entries] of Object.entries(persisted)) {
        merged[collectionId] = mergeBlanked(entries, s.blankedSecrets[collectionId] ?? []);
      }
      return { blankedSecrets: merged };
    }),
  dismissBlankedSecrets: (collectionId) =>
    set((s) => {
      const { [collectionId]: _gone, ...rest } = s.blankedSecrets;
      return { blankedSecrets: rest };
    }),
}));
