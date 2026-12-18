import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import {
  type ArazzoDocument,
  MAX_ARAZZO_SOURCE_BYTES,
  parseArazzoDocument,
  parseStructuredText,
} from '@shared/arazzo/document';
import type { ArazzoSources } from '@shared/arazzo/sources';
import type { ArazzoIssue } from '@shared/arazzo/validate';

/** Fetches a remote source description (the runner passes the guarded HTTP executor). */
export type FetchSourceText = (url: string) => Promise<string>;

export interface LoadedArazzo {
  path: string;
  document: ArazzoDocument;
  sources: ArazzoSources;
  /** Problems loading source descriptions, in the validator's issue shape. */
  issues: ArazzoIssue[];
}

export interface ArazzoLoadOptions {
  /** `name=path-or-url` replacements for source description locations. */
  sourceOverrides?: Record<string, string>;
  fetchText: FetchSourceText;
}

async function readLocal(path: string): Promise<string> {
  const text = await readFile(path, 'utf8');
  if (text.length > MAX_ARAZZO_SOURCE_BYTES) {
    throw new Error(`${path} is larger than ${MAX_ARAZZO_SOURCE_BYTES} bytes.`);
  }
  return text;
}

/**
 * Reads an Arazzo Description and every OpenAPI / AsyncAPI source it names.
 * Relative locations resolve against the Arazzo file's directory; `http(s)`
 * locations go through `fetchText` (the CLI's SSRF-guarded HTTP path). A source
 * that fails to load becomes an issue, so only the workflows that use it are
 * blocked. Arazzo-type sources are not loaded (reported by validation).
 */
export async function loadArazzoFile(
  file: string,
  options: ArazzoLoadOptions
): Promise<LoadedArazzo> {
  const path = resolve(file);
  const document = parseArazzoDocument(await readLocal(path));
  const sources: ArazzoSources = {};
  const issues: ArazzoIssue[] = [];
  const descriptions = Array.isArray(document.sourceDescriptions)
    ? document.sourceDescriptions
    : [];
  for (const [index, description] of descriptions.entries()) {
    if (!description || typeof description.name !== 'string') continue;
    if (description.type === 'arazzo') continue;
    const type = description.type === 'asyncapi' ? 'asyncapi' : 'openapi';
    const location = options.sourceOverrides?.[description.name] ?? description.url;
    try {
      if (typeof location !== 'string' || location === '') {
        throw new Error('the source description has no url.');
      }
      let text: string;
      let url: string;
      if (/^https?:\/\//i.test(location)) {
        text = await options.fetchText(location);
        url = location;
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(location) && !/^[a-z]:[\\/]/i.test(location)) {
        throw new Error(`the '${location.split(':')[0]}:' scheme is not supported.`);
      } else {
        const local = isAbsolute(location) ? location : resolve(dirname(path), location);
        text = await readLocal(local);
        url = local;
      }
      sources[description.name] = {
        type,
        url,
        document: parseStructuredText(text, `Source '${description.name}'`),
      };
    } catch (error) {
      issues.push({
        severity: 'warning',
        code: 'source-load-failed',
        path: `/sourceDescriptions/${index}`,
        message: `Source '${description.name}' could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return { path, document, sources, issues };
}
