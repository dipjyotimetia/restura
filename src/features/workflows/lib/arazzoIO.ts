/**
 * Arazzo import / export for the app (issue #1512). An import takes the
 * Arazzo file plus the OpenAPI / AsyncAPI files it names (matched by file
 * name), so nothing is fetched from the network. The stored document is the
 * parsed document unchanged; export serialises it back to YAML or JSON.
 */
import {
  type ArazzoDocument,
  looksLikeArazzo,
  parseArazzoDocument,
  parseStructuredText,
  serializeArazzo,
} from '@shared/arazzo/document';
import type { ArazzoSources } from '@shared/arazzo/sources';
import { type ArazzoIssue, validateArazzoDocument } from '@shared/arazzo/validate';
import { v4 as uuidv4 } from 'uuid';
import type { ArazzoStoredDocument } from '@/store/useArazzoWorkflowStore';

export interface ImportFile {
  name: string;
  text: string;
}

export type ArazzoImportResult =
  | { ok: true; stored: ArazzoStoredDocument; issues: ArazzoIssue[] }
  | { ok: false; error: string };

/** True when the text is an Arazzo Description (top-level `arazzo` field). */
export function isArazzoText(text: string): boolean {
  try {
    return looksLikeArazzo(parseStructuredText(text, 'file'));
  } catch {
    return false;
  }
}

function baseName(location: string): string {
  const clean = location.split(/[?#]/)[0] ?? location;
  return clean.split(/[\\/]/).pop() ?? clean;
}

/** Issues for a stored document: sources the import did not include, then validation. */
export function arazzoIssues(document: ArazzoDocument, sources: ArazzoSources): ArazzoIssue[] {
  const missing: ArazzoIssue[] = [];
  (document.sourceDescriptions ?? []).forEach((source, index) => {
    if (source?.type === 'arazzo' || !source?.name || sources[source.name]) return;
    missing.push({
      severity: 'warning',
      code: 'source-not-imported',
      path: `/sourceDescriptions/${index}`,
      message: `Source '${source.name}' (${source.url}) was not among the imported files; select it together with the Arazzo file.`,
    });
  });
  return [...missing, ...validateArazzoDocument(document, sources)];
}

export function parseArazzoImport(
  files: readonly ImportFile[],
  collectionId: string
): ArazzoImportResult {
  const main = files.find((file) => isArazzoText(file.text));
  if (!main) return { ok: false, error: 'None of the selected files is an Arazzo description.' };
  try {
    const document = parseArazzoDocument(main.text);
    const sources: ArazzoSources = {};
    for (const description of document.sourceDescriptions ?? []) {
      if (!description?.name || description.type === 'arazzo') continue;
      const wanted = baseName(String(description.url ?? ''));
      const file = files.find((candidate) => candidate !== main && candidate.name === wanted);
      if (!file) continue;
      sources[description.name] = {
        type: description.type === 'asyncapi' ? 'asyncapi' : 'openapi',
        url: String(description.url),
        document: parseStructuredText(file.text, `Source '${description.name}'`),
      };
    }
    const now = Date.now();
    const stored: ArazzoStoredDocument = {
      id: uuidv4(),
      collectionId,
      fileName: main.name,
      document,
      sources,
      createdAt: now,
      updatedAt: now,
    };
    return { ok: true, stored, issues: arazzoIssues(document, sources) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Invalid Arazzo description.',
    };
  }
}

export function exportArazzo(
  stored: ArazzoStoredDocument,
  format: 'yaml' | 'json'
): {
  fileName: string;
  text: string;
  mimeType: string;
} {
  const stem = stored.fileName.replace(/([.-]arazzo)?\.(ya?ml|json)$/i, '') || 'workflows';
  return {
    fileName: `${stem}.arazzo.${format}`,
    text: serializeArazzo(stored.document, format),
    mimeType: format === 'json' ? 'application/json' : 'application/yaml',
  };
}
