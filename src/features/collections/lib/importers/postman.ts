import {
  importPostmanCollection,
  importPostmanV3Files as importPostmanV3FilesShared,
  type PostmanImportResult,
  type PostmanSourceVersion,
  type PostmanV3FileMap,
} from '@shared/collections/postman';
import type { ImportResult, ImportWarning } from './types';

/** "Postman v2.1" / "Postman v3" — shown in the import preview. */
export function postmanVersionLabel(version: PostmanSourceVersion): string {
  return version === '3.0' ? 'Postman v3' : `Postman v${version}`;
}

function toImportResult(result: PostmanImportResult): ImportResult & {
  detectedVersion: PostmanSourceVersion;
} {
  const warnings: ImportWarning[] = result.report.warnings;
  return {
    collection: result.collection,
    warnings: [...warnings],
    detectedVersion: result.detectedVersion,
    sourceLabel: postmanVersionLabel(result.detectedVersion),
  };
}

/**
 * Import a v2.x / v3 single document through the shared parser (ADR 0034), returning
 * warnings + the detected version. Constructs Restura cannot model stay in the `_postman` sidecar.
 */
export function importPostmanWithReport(data: unknown) {
  return toImportResult(importPostmanCollection(data));
}

/** Import a v3 folder or unzipped archive given as `{ relativePath: contents }`. */
export function importPostmanV3Files(
  files: PostmanV3FileMap,
  options: { pickedRoot?: boolean } = {}
) {
  return toImportResult(importPostmanV3FilesShared(files, { v3: options }));
}
