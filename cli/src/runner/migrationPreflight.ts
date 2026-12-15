import {
  getPostmanSidecar,
  type PostmanImportIssue,
  type PostmanSourceVersion,
} from '@shared/collections/postman';
import type { Collection, CollectionItem } from '@shared/types';
import { fromPostman, type LoadedRequest } from './collectionLoader.js';
import type { CliPostmanImportReport } from './postmanImport.js';

/**
 * Read-only Postman migration preflight (#1475): a pure analyser over the
 * imported tree, the importer's diagnostics and the CLI's runtime facts. It
 * never sends a request or runs a script, and its reports carry fixed codes and
 * source identities only: no names, URLs, scripts, values or paths.
 */

/** Why an input was refused. Fixed codes: never a parser message or a path. */
export type MigrationInputErrorCode =
  /** Remote, absolute, drive-letter or `..` path outside the input root. */
  | 'path-refused'
  | 'not-found'
  | 'symlink-refused'
  /** Not a Postman v2.x / v3 file, v3 folder or v3 archive. */
  | 'unsupported-input'
  /** Over a size, count or nesting cap. */
  | 'limit-exceeded'
  /** The file changed while it was read. */
  | 'input-changed'
  | 'unreadable'
  /** The input could not be parsed. */
  | 'corrupt-input'
  /** The exclusions file is malformed or names an item the report does not list. */
  | 'invalid-exclusions';

export type MigrationInputKind = 'source' | 'exclusions';

export class MigrationInputError extends Error {
  readonly code: MigrationInputErrorCode;
  readonly input: MigrationInputKind;

  constructor(code: MigrationInputErrorCode, input: MigrationInputKind = 'source') {
    super(`Invalid migration ${input}: ${code}`);
    this.name = 'MigrationInputError';
    this.code = code;
    this.input = input;
  }
}

/** The report for input that could not be inspected (exit 3). */
export interface MigrationInputErrorReport {
  schemaVersion: 1;
  target: 'cli';
  verdict: 'invalid-input';
  error: { input: MigrationInputKind; code: MigrationInputErrorCode };
}

type Reason =
  | 'runtime-refusal'
  | 'runtime-skip'
  | 'possible-unsupported-script-bridge'
  | 'script-behavior-unknown'
  | 'environment-required'
  | 'import-diagnostic'
  | 'ambiguous-import-diagnostic'
  | 'baseline-not-run';

type ItemKind = 'collection' | 'folder' | 'request' | 'placeholder';

export interface MigrationExclusion {
  id: string;
  explanation: string;
  approver: string;
}

interface Item {
  /** `postman:<declared item id>`, or `item:<pointer>` into the ordered source tree. */
  id: string;
  identity: 'declared-id' | 'source-pointer';
  kind: ItemKind;
  status: 'candidate' | 'blocked' | 'unknown';
  reason: Reason;
  /** Importer reason codes attributed to this item, e.g. `unsupported-item-kind`. */
  diagnostics?: string[];
  exclusion?: { explanation: string; approver: string };
}

/** An importer diagnostic that names no single source item. */
interface UnattributedDiagnostic {
  code: string;
  reason: 'ambiguous-source-identity' | 'no-source-item';
  /** Every item the diagnostic could belong to (each is also marked unknown). */
  candidates?: string[];
}

export interface MigrationPreflightReport {
  schemaVersion: 1;
  format: 'postman-v2' | 'postman-v3';
  sourceVersion: PostmanSourceVersion;
  target: 'cli';
  verification: 'not-verified';
  verificationReason: 'baseline-not-run' | 'no-eligible-items';
  verdict: 'blocked' | 'not-verified';
  totals: {
    /** Request and placeholder items in the source, excluded ones included. */
    declared: number;
    excluded: number;
    eligible: number;
    requests: number;
    runtimeSkips: number;
    importDiagnostics: number;
    verified: 0;
  };
  items: Item[];
  unattributedDiagnostics: UnattributedDiagnostic[];
}

export interface MigrationAnalysisInput {
  collection: Collection;
  report: CliPostmanImportReport;
  /** Declared source item IDs by pointer (`/0/2`), when the raw source was read. */
  declaredIds?: ReadonlyMap<string, string>;
  exclusions?: readonly MigrationExclusion[];
}

const UNSUPPORTED_BRIDGE = /\b(?:pm|rs)\s*\.\s*(?:sendRequest|cookies|vault)\b/u;
/** A placeholder's name ends with its unsupported kind: `Name (LLM request)`. */
const PLACEHOLDER_LABEL = / \([^()]*\)$/u;

interface SourceNode {
  pointer: string;
  id: string;
  identity: Item['identity'];
  kind: ItemKind;
  /** Names an importer diagnostic may use for this item. */
  names: string[];
  diagnostics: string[];
  ambiguous: boolean;
}

function isPlaceholder(item: CollectionItem): boolean {
  // The loader's rule: an empty folder that holds a raw unsupported item.
  return getPostmanSidecar(item)?.item !== undefined && (item.items ?? []).length === 0;
}

/** Every source item in order, identified by its declared ID or its pointer. */
function sourceNodes(c: Collection, declaredIds: ReadonlyMap<string, string>): SourceNode[] {
  const node = (pointer: string, kind: ItemKind, names: string[]): SourceNode => {
    const declared = declaredIds.get(pointer);
    return {
      pointer,
      id: declared ? `postman:${declared}` : `item:${pointer || '/'}`,
      identity: declared ? 'declared-id' : 'source-pointer',
      kind,
      names,
      diagnostics: [],
      ambiguous: false,
    };
  };
  const nodes = [node('', 'collection', [c.name])];
  const walk = (items: CollectionItem[], parent: string): void => {
    items.forEach((item, index) => {
      const pointer = `${parent}/${index}`;
      if (item.type !== 'folder') {
        nodes.push(node(pointer, 'request', [item.name]));
      } else if (isPlaceholder(item)) {
        const original = item.name.replace(PLACEHOLDER_LABEL, '');
        nodes.push(node(pointer, 'placeholder', [item.name, original]));
      } else {
        nodes.push(node(pointer, 'folder', [item.name]));
        walk(item.items ?? [], pointer);
      }
    });
  };
  walk(c.items ?? [], '');
  return nodes;
}

/** Item names replaced by their index, so loader paths become source pointers. */
function withPointerNames(items: CollectionItem[]): CollectionItem[] {
  return items.map((item, index) => ({
    ...item,
    name: String(index),
    ...(item.items ? { items: withPointerNames(item.items) } : {}),
  }));
}

function diagnosticCode(issue: PostmanImportIssue): string {
  return issue.kind === 'unmodelled-construct' ? issue.construct : issue.kind;
}

/** Attach each importer diagnostic to the one item it names, or record why it cannot. */
function attributeDiagnostics(
  nodes: SourceNode[],
  report: CliPostmanImportReport
): UnattributedDiagnostic[] {
  const unattributed: UnattributedDiagnostic[] = [];
  for (const issue of report.warnings) {
    const code = diagnosticCode(issue);
    const name = 'requestName' in issue ? issue.requestName : undefined;
    // A diagnostic without an item name (the schema version) is about the collection.
    let matches = nodes.slice(0, 1);
    if (name !== undefined) matches = nodes.filter((n) => n.names.includes(name));
    const [only] = matches;
    if (matches.length === 1 && only) {
      if (!only.diagnostics.includes(code)) only.diagnostics.push(code);
    } else if (matches.length === 0) {
      unattributed.push({ code, reason: 'no-source-item' });
    } else {
      // Duplicate names: never guess which item the importer meant.
      for (const match of matches) match.ambiguous = true;
      unattributed.push({
        code,
        reason: 'ambiguous-source-identity',
        candidates: matches.map(({ id }) => id),
      });
    }
  }
  return unattributed;
}

function requestStatus(loaded: LoadedRequest | undefined): Pick<Item, 'status' | 'reason'> {
  // A leaf the loader did not return is one the CLI skips (preset, placeholder, unknown kind).
  if (!loaded) return { status: 'blocked', reason: 'runtime-skip' };
  const { blocked, request, secretVariableNames, privateVariableNames } = loaded;
  if (blocked) return { status: 'blocked', reason: 'runtime-refusal' };
  const scripts = [request.preRequestScript, request.testScript].filter(Boolean);
  if (scripts.some((script) => UNSUPPORTED_BRIDGE.test(script ?? ''))) {
    return { status: 'unknown', reason: 'possible-unsupported-script-bridge' };
  }
  if (scripts.length > 0) return { status: 'unknown', reason: 'script-behavior-unknown' };
  if (secretVariableNames?.length || privateVariableNames?.length) {
    return { status: 'unknown', reason: 'environment-required' };
  }
  return { status: 'candidate', reason: 'baseline-not-run' };
}

function toItem(node: SourceNode, loaded: Map<string, LoadedRequest>): Item | undefined {
  const leaf = node.kind === 'request' || node.kind === 'placeholder';
  if (!leaf && node.diagnostics.length === 0 && !node.ambiguous) return undefined;
  let state: Pick<Item, 'status' | 'reason'> = { status: 'candidate', reason: 'baseline-not-run' };
  if (leaf) state = requestStatus(loaded.get(node.pointer));
  // An approximated, or possibly approximated, import is never a clean candidate.
  if (state.status === 'candidate' && node.diagnostics.length > 0) {
    state = { status: 'unknown', reason: 'import-diagnostic' };
  } else if (state.status === 'candidate' && node.ambiguous) {
    state = { status: 'unknown', reason: 'ambiguous-import-diagnostic' };
  }
  return {
    id: node.id,
    identity: node.identity,
    kind: node.kind,
    ...state,
    ...(node.diagnostics.length > 0 ? { diagnostics: node.diagnostics } : {}),
  };
}

function applyExclusions(items: Item[], exclusions: readonly MigrationExclusion[]): void {
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const { id, explanation, approver } of exclusions) {
    const item = byId.get(id);
    // Only request-level items are checks. An unknown or repeated ID is a mistake, not a no-op.
    if (!item || item.exclusion || (item.kind !== 'request' && item.kind !== 'placeholder')) {
      throw new MigrationInputError('invalid-exclusions', 'exclusions');
    }
    item.exclusion = { explanation, approver };
  }
}

export function analyseMigration(input: MigrationAnalysisInput): MigrationPreflightReport {
  const { collection, report } = input;
  const nodes = sourceNodes(collection, input.declaredIds ?? new Map());
  const unattributedDiagnostics = attributeDiagnostics(nodes, report);
  const pointerTree = { ...collection, items: withPointerNames(collection.items ?? []) };
  const loaded = fromPostman(pointerTree, report, false);
  const byPointer = new Map(loaded.requests.map((r) => [`/${r.relativePath}`, r]));
  const items = nodes.flatMap((node) => toItem(node, byPointer) ?? []);
  applyExclusions(items, input.exclusions ?? []);

  const checks = items.filter(({ kind }) => kind === 'request' || kind === 'placeholder');
  const excluded = checks.filter(({ exclusion }) => exclusion).length;
  const eligible = checks.length - excluded;
  const blocked = items.some(({ status, exclusion }) => status === 'blocked' && !exclusion);
  return {
    schemaVersion: 1,
    format: report.sourceVersion === '3.0' ? 'postman-v3' : 'postman-v2',
    sourceVersion: report.sourceVersion,
    target: 'cli',
    // No baseline runs here, so nothing is verified: even a clean report is not a pass.
    verification: 'not-verified',
    verificationReason: eligible === 0 ? 'no-eligible-items' : 'baseline-not-run',
    verdict: blocked ? 'blocked' : 'not-verified',
    totals: {
      declared: checks.length,
      excluded,
      eligible,
      requests: loaded.requests.length,
      runtimeSkips: items.filter(({ reason }) => reason === 'runtime-skip').length,
      importDiagnostics: report.warnings.length,
      verified: 0,
    },
    items,
    unattributedDiagnostics,
  };
}

/** The typed report for an input error: fixed codes only. */
export function toInputErrorReport(error: MigrationInputError): MigrationInputErrorReport {
  return {
    schemaVersion: 1,
    target: 'cli',
    verdict: 'invalid-input',
    error: { input: error.input, code: error.code },
  };
}

/** Escape free text (an exclusion's note) for a Markdown table cell. */
function cell(text: string): string {
  return text.replace(/[\\|`*_<>[\]]/gu, '\\$&');
}

export function formatMigrationMarkdown(
  report: MigrationPreflightReport | MigrationInputErrorReport
): string {
  if (report.verdict === 'invalid-input') {
    const { input, code } = report.error;
    return [
      '# Postman migration preflight',
      '',
      `Target: CLI · Verdict: invalid-input · Input: ${input} · Reason: ${code}`,
      '',
    ].join('\n');
  }
  const { totals } = report;
  const rows = report.items.map((item) => {
    const exclusion = item.exclusion
      ? `excluded by ${cell(item.exclusion.approver)}: ${cell(item.exclusion.explanation)}`
      : '';
    const diagnostics = item.diagnostics?.join(', ') ?? '';
    const columns = [item.id, item.kind, item.status, item.reason, diagnostics, exclusion];
    return `| ${columns.join(' | ')} |`;
  });
  const unattributed = report.unattributedDiagnostics.map(
    ({ code, reason, candidates }) =>
      `- ${code}: ${reason}${candidates ? ` (${candidates.join(', ')})` : ''}`
  );
  const notes = unattributed.length > 0 ? ['', 'Unattributed import diagnostics:', ''] : [];
  return [
    '# Postman migration preflight',
    '',
    `Target: CLI · Source: Postman ${report.sourceVersion} · Verdict: ${report.verdict} (${report.verificationReason})`,
    '',
    `Declared: ${totals.declared} · Excluded: ${totals.excluded} · Eligible: ${totals.eligible} · Verified: 0`,
    '',
    `Loaded requests: ${totals.requests} · Runtime skips: ${totals.runtimeSkips} · Import diagnostics: ${totals.importDiagnostics}`,
    '',
    'Static inspection only: a candidate is not verified. IDs are declared Postman item IDs or',
    'pointers into the ordered source tree, not assertion IDs.',
    '',
    '| Item | Kind | Status | Reason | Import diagnostics | Exclusion |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    ...notes,
    ...unattributed,
    '',
  ].join('\n');
}
