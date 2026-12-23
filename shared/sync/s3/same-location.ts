import type { S3SyncBindingInfo } from './ipc-types';

/** Whether two bindings point at the same synced copy, whatever their credentials. */
export function sameS3Location(a: S3SyncBindingInfo, b: S3SyncBindingInfo): boolean {
  return (
    a.endpoint === b.endpoint &&
    a.region === b.region &&
    a.bucket === b.bucket &&
    a.prefix === b.prefix &&
    a.addressing === b.addressing &&
    a.encrypt === b.encrypt
  );
}
