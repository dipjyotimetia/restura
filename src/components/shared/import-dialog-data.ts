import {
  isPostmanV3Paths,
  POSTMAN_V3_LIMITS,
  PostmanV3ContainerError,
  type PostmanV3FileMap,
} from '@shared/collections/postman';
import { collectPostmanFolderFiles } from '@shared/collections/postman/v3-folder';
import { YAML_IMPORT_SCHEMA } from '@shared/yaml/import-schema';
import { load } from 'js-yaml';
import {
  isHoppscotchEnvironment,
  validateImportedCollection,
} from '@/features/collections/lib/importers';
import type { ImportWarning } from '@/features/collections/lib/importers/types';
import { getElectronAPI, workerAuthHeaders, workerBaseUrl } from '@/lib/shared/platform';
import type { Collection } from '@/types';

/** Refuse a parsed collection the app's own schema rejects, before it is shown or saved. */
export function assertImportable(collection: Collection): void {
  const validation = validateImportedCollection(collection);
  if (validation.ok) return;
  throw new Error(`Imported collection failed validation: ${validation.issues.join('; ')}`);
}

export type ImportType =
  | 'postman'
  | 'insomnia'
  | 'openapi'
  | 'opencollection'
  | 'hoppscotch'
  | 'bruno'
  | 'http'
  | 'har'
  | 'curl'
  | 'url';

export type ParsedImportType = Exclude<ImportType, 'url' | 'har'>;

export interface FormatMeta {
  id: ImportType;
  name: string;
  accept: string;
  /** What this source holds and what the import leaves out; shown in a HelpTip. */
  help: string;
}

export const FORMATS: FormatMeta[] = [
  {
    id: 'postman',
    name: 'Postman',
    accept: '.json,.yaml,.yml,.zip',
    help: 'Postman v2.1 and v3 collections, environments and globals, with their auth and scripts. A v3 collection can be a folder, a .zip, or one JSON or YAML file.',
  },
  {
    id: 'insomnia',
    name: 'Insomnia',
    accept: '.json,.yaml,.yml',
    help: 'Insomnia v4 and v5 workspaces, with their folders, requests and auth.',
  },
  {
    id: 'openapi',
    name: 'OpenAPI',
    accept: '.json,.yaml,.yml',
    help: 'OpenAPI 3.x and Swagger 2.0. Each operation becomes a request with an example body, in a folder named after its tag.',
  },
  {
    id: 'opencollection',
    name: 'OpenCollection',
    accept: '.json,.yaml,.yml',
    help: 'The format that Bruno 3.1 and later exports, with its folders, auth and environments.',
  },
  {
    id: 'hoppscotch',
    name: 'Hoppscotch',
    accept: '.json,.yaml,.yml',
    help: 'Hoppscotch collections and environments. Scripts are kept, but their pw.* and hopp.* calls need rewriting to rs.*.',
  },
  {
    id: 'bruno',
    name: 'Bruno',
    accept: '.bru,.zip',
    help: 'Bruno legacy .bru files: one file, or a workspace as a .zip. For Bruno 3.1 and later, use OpenCollection. Scripts are kept, but their bru, req and res calls need rewriting to rs.*. Assertions are not imported.',
  },
  {
    id: 'http',
    name: '.http File',
    accept: '.http,.rest',
    help: 'Files for VS Code REST Client and JetBrains HTTP Client. JetBrains scripts are stored but do not run.',
  },
  {
    id: 'har',
    name: 'HAR',
    accept: '.har,.json',
    help: 'HTTP Archive 1.2 files captured by a browser or a proxy. You choose which requests to import. Cookies and response bodies are left out.',
  },
  {
    id: 'curl',
    name: 'cURL',
    accept: '.sh,.txt',
    help: 'One cURL command written for a POSIX shell. Options that cannot be imported are listed as warnings.',
  },
  {
    id: 'url',
    name: 'Remote URL',
    accept: '',
    help: 'A public HTTPS address with no credentials in it, or a Restura share link. A share link is decrypted on this device and its key is never sent.',
  },
];

export function detectRemoteFormat(text: string, sourceUrl: string): ParsedImportType {
  const format = detectImportFormat(text, new URL(sourceUrl).pathname);
  if (format === 'har') {
    throw new Error('Remote import is not a supported Restura collection or specification format.');
  }
  return format;
}

/**
 * Detect an import file's format from its name and contents — used when a
 * file is dropped anywhere on the window, so no format tab was chosen.
 */
export function detectImportFormat(text: string, fileName: string): ParsedImportType | 'har' {
  const pathname = fileName.toLowerCase();
  if (pathname.endsWith('.har')) return 'har';
  if (pathname.endsWith('.bru')) return 'bruno';
  if (pathname.endsWith('.http') || pathname.endsWith('.rest')) return 'http';
  if (/^\s*(?:meta|vars)\s*\{/m.test(text)) return 'bruno';
  // Structural JSON/YAML first: an OpenAPI/Insomnia YAML may carry a markdown
  // "### Heading" or a "GET https://…" example inside a description block,
  // which the `.http` text heuristic would otherwise claim.
  let data: unknown;
  let parseError: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    try {
      data = load(text, { schema: YAML_IMPORT_SCHEMA });
    } catch (err) {
      parseError = err;
    }
  }
  if (!data || typeof data !== 'object') {
    if (/^\s*(?:###|[A-Z]+\s+https?:\/\/)/m.test(text)) return 'http';
    if (parseError) throw parseError;
    throw new Error('The format of this file could not be detected.');
  }
  // Hoppscotch "Export all collections" writes a top-level array.
  if (Array.isArray(data)) {
    if (data.length > 0 && data.every(isHoppscotchCollectionShape)) return 'hoppscotch';
    throw new Error(
      'This file is not a supported collection, environment, or specification format.'
    );
  }
  const record = data as Record<string, unknown>;
  if (
    record.log &&
    typeof record.log === 'object' &&
    Array.isArray((record.log as { entries?: unknown }).entries)
  ) {
    return 'har';
  }
  if (typeof record.opencollection === 'string') return 'opencollection';
  if (typeof record.openapi === 'string' || typeof record.swagger === 'string') return 'openapi';
  if (record.info && typeof record.info === 'object' && 'schema' in record.info) return 'postman';
  // A Postman environment or globals file (`*.postman_environment.json`).
  if (typeof record._postman_variable_scope === 'string' && Array.isArray(record.values)) {
    return 'postman';
  }
  // A Postman API answer, or a data dump (the importer says how to export instead).
  if (record.collection && typeof record.collection === 'object' && 'info' in record.collection) {
    return 'postman';
  }
  if (Array.isArray(record.collections) && Array.isArray(record.environments)) return 'postman';
  // Postman v3 logical tree (single JSON / YAML file).
  if (record.$kind === 'collection') return 'postman';
  if (record._type === 'export' || Array.isArray(record.resources)) return 'insomnia';
  if (isHoppscotchCollectionShape(record) || isHoppscotchEnvironment(record)) return 'hoppscotch';
  throw new Error('This file is not a supported collection, environment, or specification format.');
}

function isHoppscotchCollectionShape(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return 'v' in record && (Array.isArray(record.requests) || Array.isArray(record.folders));
}

export async function fetchRemoteArtifact(url: string): Promise<string> {
  const electron = getElectronAPI();
  if (electron?.deepLinks) {
    const result = await electron.deepLinks.fetchImport(url);
    if (!result.ok) throw new Error(result.error);
    return result.text;
  }
  const response = await fetch(`${workerBaseUrl()}/api/import/fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...workerAuthHeaders() },
    body: JSON.stringify({ url }),
  });
  const result = (await response.json()) as { text?: unknown; error?: unknown };
  if (!response.ok || typeof result.text !== 'string') {
    throw new Error(typeof result.error === 'string' ? result.error : 'Remote import failed.');
  }
  return result.text;
}

/** A dropped / picked .zip is a Postman v3 archive when it holds v3 files; else Bruno. */
export function detectZipImportFormat(paths: readonly string[]): 'postman' | 'bruno' {
  return isPostmanV3Paths(paths) ? 'postman' : 'bruno';
}

/**
 * Thin File adapter over the shared folder walk (`collectPostmanFolderFiles`):
 * caps are applied to `File.size` before anything is read, only YAML / JSON is
 * read, and non-YAML files under `.resources/` are recorded as unread.
 */
export async function readPostmanFolderFiles(files: readonly File[]): Promise<PostmanV3FileMap> {
  return collectPostmanFolderFiles(
    files.map((f) => ({
      path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
      size: f.size,
      read: () => f.text(),
    }))
  );
}

/**
 * A picked folder with request files but no `.resources/` entries: either a
 * hand-made folder or a picker that skipped hidden directories. Collection and
 * folder metadata (auth, scripts, variables, examples) would then be missing.
 */
export function folderPickWarnings(files: PostmanV3FileMap): ImportWarning[] {
  const paths = Object.keys(files);
  const hasResources = paths.some((p) => p.split('/').includes('.resources'));
  if (hasResources || !isPostmanV3Paths(paths)) return [];
  return [
    {
      kind: 'unmodelled-construct',
      construct: 'folder-resources',
      requestName: paths[0]?.split('/')[0] ?? 'folder',
      detail:
        'No .resources folders were included, so collection / folder auth, scripts, variables and examples may be missing; import a .zip of the folder instead',
    },
  ];
}

/**
 * Read a picked / dropped .zip, refusing it by `File.size` BEFORE its bytes
 * are loaded into memory (the shared reader re-checks the byte length).
 */
export async function readZipBytes(file: File): Promise<Uint8Array> {
  if (file.size > POSTMAN_V3_LIMITS.maxArchiveBytes) {
    throw new PostmanV3ContainerError('archive is too large');
  }
  return new Uint8Array(await file.arrayBuffer());
}

/** A dropped .zip: a Postman v3 archive when it holds v3 files, else a Bruno export. */
export async function detectDroppedZip(file: File): Promise<'postman' | 'bruno'> {
  const bytes = await readZipBytes(file);
  const { listZipEntryNames } = await import('@shared/collections/postman/v3-archive');
  return detectZipImportFormat(listZipEntryNames(bytes));
}

/** True when a drop carries a directory (its File has no readable contents). */
export function isDirectoryDrop(dataTransfer: DataTransfer): boolean {
  const item = dataTransfer.items?.[0] as
    | (DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null })
    | undefined;
  return item?.webkitGetAsEntry?.()?.isDirectory === true;
}

export const DIRECTORY_DROP_MESSAGE =
  'Folders cannot be dropped here: drop a .zip of the collection folder, or use "Import folder".';

/** A picked file whose sniffed format differs from the selected card. */
export interface FormatMismatch {
  file: File;
  detected: Exclude<ImportType, 'url'>;
}

/** Display name of a format card, without a trailing "File" (".http File" → ".http"). */
export function importFormatName(id: ImportType): string {
  const name = FORMATS.find((f) => f.id === id)?.name ?? id;
  return name.replace(/\s+file$/i, '');
}

/** What went wrong, with the files that source takes when this one is not even text of its kind. */
export function importErrorText(error: unknown, format: FormatMeta | undefined): string {
  const message = error instanceof Error ? error.message : 'Failed to import collection';
  if (!(error instanceof SyntaxError) || !format?.accept) return message;
  return `This is not a ${importFormatName(format.id)} file (${format.accept.replaceAll(',', ', ')}): ${message}`;
}

/** Best-effort format sniff for a picked/dropped file; undefined when unsure. */
export async function sniffImportFormat(
  file: File
): Promise<Exclude<ImportType, 'url'> | undefined> {
  try {
    if (file.name.toLowerCase().endsWith('.zip')) return await detectDroppedZip(file);
    return detectImportFormat(await file.text(), file.name);
  } catch {
    return undefined;
  }
}
