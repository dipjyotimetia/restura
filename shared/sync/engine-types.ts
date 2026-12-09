/**
 * Dependency-light result types of the sync engine, importable by IPC and UI
 * type declarations without pulling the engine's OpenCollection imports.
 */
import type { StructuredMerge } from './structured-merge';

export interface SyncFileConflict {
  path: string;
  base?: string;
  local?: string;
  remote?: string;
  /** Present when both sides edited a YAML document; absent for edit-vs-delete. */
  structured?: StructuredMerge;
}

/** Final content per conflicting path; `null` deletes the file. */
export type SyncResolutions = Record<string, string | null>;
