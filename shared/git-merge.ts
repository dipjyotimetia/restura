/**
 * Compatibility re-export. The structured 3-way merge now lives in
 * `shared/sync/structured-merge.ts` so git, folder sync and bucket sync share
 * one engine (ADR 0047).
 */
export {
  applyStructuredChoices,
  createStructuredMerge,
  type StructuredChoice,
  type StructuredConflict,
  type StructuredMerge,
  type StructuredMergeValue,
} from './sync/structured-merge';
