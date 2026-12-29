import {
  type HttpFileDocument,
  type HttpFileIssue,
  type HttpFilePlan,
  type HttpFileRequest,
  httpFileToCollection,
  parseHttpFile,
} from '@shared/collections/http-file';
import { HELPERS } from '@shared/variables/dynamic';
import { scanVariableTokens } from '@shared/variables/tokens';
import { v4 as uuid } from 'uuid';
import type { CollectionItem, HttpRequest } from '@/types';
import { coerceHttpMethod, type ImportResult, type ImportWarning } from './types';

export interface ImportHttpFileOptions {
  /** Source filename, used only to derive the collection/environment name. */
  fileName?: string;
}

/** Requests that can't become an HTTP request at all. */
const SKIPPED_KINDS: ReadonlySet<string> = new Set(['request-line', 'protocol']);

/** These stop a send, and have a warning of their own here. */
const SAID_ELSEWHERE: ReadonlySet<string> = new Set([
  'body-file',
  'helper',
  'method',
  'pre-request-script',
]);

/** Of what is only left out of a send, what the import loses too. */
const REPORTED_NOTES: ReadonlySet<string> = new Set([
  'import',
  'response-handler',
  'response-link-text',
]);

const isReported = ({ effect, kind }: HttpFileIssue) =>
  effect === 'blocks' ? !SAID_ELSEWHERE.has(kind) : REPORTED_NOTES.has(kind);

/**
 * A `.http` / `.rest` file as a collection, through the parser the CLI and the VS Code
 * extension use (`shared/collections/http-file`). Nothing is sent here, so a construct
 * that stops a send there is a warning, and scripts of other tools are kept as text.
 */
export function importHttpFile(source: string, options: ImportHttpFileOptions = {}): ImportResult {
  const name = options.fileName
    ? options.fileName.replace(/\.(http|rest)$/i, '')
    : 'HTTP File Import';
  const doc = parseHttpFile(source);
  const { collection, plans } = httpFileToCollection(doc, { name, splitQuery: true });
  const warnings: ImportWarning[] = [];

  const items = collection.items.flatMap((item, i): CollectionItem[] => {
    const parsed = doc.requests[i];
    const plan = plans[i];
    if (!parsed || !plan || item.request?.type !== 'http') return [];
    warnIssues(parsed, plan, warnings);
    if (plan.issues.some(({ kind }) => SKIPPED_KINDS.has(kind))) return [];
    return [{ ...item, request: importedRequest(item.request, parsed, warnings) }];
  });
  for (const issue of doc.issues) {
    const { kind, message, line } = issue;
    if (isReported(issue)) {
      warnings.push({
        kind: 'unmodelled-construct',
        construct: kind,
        requestName: `line ${line}`,
        detail: message,
      });
    }
  }
  for (const [varName, count] of unknownHelpers(doc)) {
    warnings.push({ kind: 'unknown-dynamic-var', varName, count });
  }

  const result: ImportResult = { collection: { ...collection, items }, warnings };
  if (doc.variables.length > 0) {
    result.environments = [
      {
        id: uuid(),
        name: options.fileName ? `${name} variables` : 'HTTP File Variables',
        variables: doc.variables.map(({ name: key, value }) => ({
          id: uuid(),
          key,
          value,
          enabled: true,
        })),
      },
    ];
  }
  return result;
}

function warnIssues(
  parsed: HttpFileRequest,
  { name, issues, needs }: HttpFilePlan,
  warnings: ImportWarning[]
): void {
  for (const part of parsed.body) {
    if ('path' in part) warnings.push({ kind: 'unresolved-file', option: name, path: part.path });
  }
  for (const token of new Set(needs.map((need) => need.token))) {
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'reference',
      requestName: name,
      detail: `{{${token}}} reads an earlier response, which the app does not do`,
    });
  }
  const { foreignPre, foreignTest } = parsed.scripts;
  for (const issue of issues) {
    const { kind, message } = issue;
    // A handler block keeps its text and has a warning of its own below.
    if (!isReported(issue) || (kind === 'response-handler' && foreignTest)) continue;
    warnings.push({
      kind: 'unmodelled-construct',
      construct: kind === 'response-link-text' ? 'response link' : kind,
      requestName: name,
      detail: SKIPPED_KINDS.has(kind) ? `${message}, so the request was skipped` : message,
    });
  }
  for (const script of [foreignPre, foreignTest]) {
    if (!script) continue;
    warnings.push({
      kind: 'unrecognized-script-type',
      scriptType: 'jetbrains-http-client-script',
      requestName: name,
    });
  }
}

function importedRequest(
  request: HttpRequest,
  { scripts }: HttpFileRequest,
  warnings: ImportWarning[]
): HttpRequest {
  const pre = [scripts.pre, scripts.foreignPre].filter(Boolean).join('\n');
  const test = [scripts.test, scripts.foreignTest].filter(Boolean).join('\n');
  return {
    ...request,
    method: coerceHttpMethod(request.method, request.name, warnings),
    ...(pre ? { preRequestScript: pre } : {}),
    ...(test ? { testScript: test } : {}),
  };
}

/** `{{$…}}` helpers the app has no value for, and how often each is used. */
function unknownHelpers(doc: HttpFileDocument): Map<string, number> {
  const counts = new Map<string, number>();
  const texts = doc.requests.flatMap(({ url, headers, body }) => [
    url,
    ...headers.map(({ value }) => value),
    ...body.map((part) => ('text' in part ? part.text : '')),
  ]);
  for (const text of [...texts, ...doc.variables.map(({ value }) => value)]) {
    for (const { name } of scanVariableTokens(text)) {
      if (!name.startsWith('$') || Object.hasOwn(HELPERS, name.slice(1))) continue;
      counts.set(name.slice(1), (counts.get(name.slice(1)) ?? 0) + 1);
    }
  }
  return counts;
}
