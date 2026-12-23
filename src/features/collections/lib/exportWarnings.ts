import { redactVariableValue } from '@shared/collections/postman/text-redaction';
import { filledResponseVariables } from '@shared/scripts/response-variable-rows';
import type { AuthType, Collection, CollectionItem, Environment } from '@/types';
import type { BrunoExportWarning } from './bruno-exporter';
import { listNames } from './importers/protocolDowngrades';
import { streamExportLosses } from './streamExportLosses';

/** Auth types `convertAuthToInsomnia` cannot carry; they export as no-auth. */
const INSOMNIA_DROPPED_AUTH: Partial<Record<AuthType, string>> = {
  digest: 'Digest',
  oauth1: 'OAuth 1.0',
  ntlm: 'NTLM',
  'aws-signature': 'AWS Signature',
  wsse: 'WSSE',
};

/**
 * Formats that still report through string warnings. Postman v2.1 / v3 use
 * the structured export report instead (`shared/collections/postman/export-report.ts`).
 */
export type CollectionExportFormat = 'insomnia' | 'opencollection';

/** `1 SSE request is exported as a non-runnable stub` / `2 … requests are … stubs`. */
function stubHead(type: string, count: number): string {
  return count === 1
    ? `1 ${type} request is exported as a non-runnable stub`
    : `${count} ${type} requests are exported as non-runnable stubs`;
}

/**
 * Lossy-conversion advisories keyed by what was lost, each naming every
 * affected item (bounded by {@link listNames}) so the user can find them (#909).
 */
class NamedWarnings {
  private readonly groups = new Map<string, { head: (count: number) => string; names: string[] }>();

  add(key: string, name: string, head: (count: number) => string = () => key): void {
    const group = this.groups.get(key) ?? { head, names: [] };
    group.names.push(name);
    this.groups.set(key, group);
  }

  render(): string[] {
    return [...this.groups.values()].map(
      ({ head, names }) => `${head(names.length)}: ${listNames(names)}`
    );
  }
}

/** User-visible advisories for data a target format cannot faithfully carry. */
export function getCollectionExportWarnings(
  collection: Collection,
  format: CollectionExportFormat,
  environments: readonly Environment[] = []
): string[] {
  const warnings = new Set<string>();
  const named = new NamedWarnings();
  if (format === 'opencollection') {
    const leftOut = environments
      .filter((environment) => environment.collectionId === collection.id)
      .flatMap((environment) => environment.variables ?? [])
      .some(
        (variable) =>
          !variable.private &&
          !variable.secret &&
          !variable.secretRef &&
          redactVariableValue(variable.key, variable.value) !== variable.value
      );
    if (leftOut) warnings.add('Credentials in environment variables were not exported');
  }
  const visit = (items: CollectionItem[]) => {
    for (const item of items) {
      if (item.type === 'folder') {
        if (item.contractSpec) named.add('Folder contract attachments are not exported', item.name);
        if (format === 'insomnia' && (item.auth || item.preRequestScript || item.testScript)) {
          named.add('Insomnia export omits folder auth and scripts', item.name);
        }
        visit(item.items ?? []);
        continue;
      }
      if (!item.request) continue;
      const request = item.request;
      if (format === 'insomnia' && (request.type === 'grpc' || request.type === 'websocket')) {
        for (const loss of streamExportLosses(request, 'insomnia')) {
          named.add(`Insomnia export omits ${loss}`, item.name);
        }
      } else if (item.request.type !== 'http' && format !== 'opencollection') {
        const type = item.request.type.toUpperCase();
        named.add(`stub:${type}`, item.name, (count) => stubHead(type, count));
      }
      const droppedAuth =
        format === 'insomnia' && item.request.type === 'http'
          ? INSOMNIA_DROPPED_AUTH[item.request.auth.type]
          : undefined;
      if (droppedAuth) {
        named.add(
          `Insomnia export omits ${droppedAuth} auth (exported without authentication)`,
          item.name
        );
      }
      const scripted =
        'preRequestScript' in item.request &&
        (item.request.preRequestScript || item.request.testScript);
      if (format === 'insomnia' && scripted) {
        named.add('Insomnia export omits request scripts', item.name);
      }
      if (
        format === 'insomnia' &&
        item.request.type === 'http' &&
        filledResponseVariables(item.request.responseVariables).length > 0
      ) {
        named.add('Insomnia export omits response variables', item.name);
      }
    }
  };
  visit(collection.items);
  if (format !== 'opencollection' && collection.contractSpec) {
    warnings.add('Attached contract specs are not exported');
  }
  if (
    format === 'insomnia' &&
    (collection.auth ||
      collection.variables?.length ||
      collection.preRequestScript ||
      collection.testScript)
  ) {
    warnings.add('Insomnia export omits collection auth, variables, and scripts');
  }
  return [...named.render(), ...warnings];
}

/**
 * Bruno export warnings as user-facing lines: per-request stub and lossy-field
 * warnings fold into one line per protocol / lost field that names every
 * request; the rest pass through.
 */
export function summarizeBrunoExportWarnings(warnings: readonly BrunoExportWarning[]): string[] {
  const named = new NamedWarnings();
  const rest: string[] = [];
  for (const warning of warnings) {
    if (warning.kind === 'non-http-request' && warning.itemName && warning.requestType) {
      const type = warning.requestType.toUpperCase();
      named.add(type, warning.itemName, (count) =>
        count === 1
          ? `1 ${type} request is exported as a URL-only stub (Bruno has no such request type)`
          : `${count} ${type} requests are exported as URL-only stubs (Bruno has no such request type)`
      );
    } else if (warning.kind === 'lossy-field' && warning.itemName) {
      named.add(`Bruno export omits ${warning.message}`, warning.itemName);
    } else {
      rest.push(warning.message);
    }
  }
  return [...named.render(), ...rest];
}

/** Most warning lines an export toast shows before "and N more". */
export const MAX_TOAST_WARNINGS = 4;

/**
 * Title + description for an export-warning toast. Every line is kept up to
 * {@link MAX_TOAST_WARNINGS} (each already names its items), so the toast
 * never hides affected items behind a bare "+N more" count.
 */
export function formatExportWarningsToast(
  warnings: readonly string[],
  label: string
): { title: string; description?: string } | undefined {
  if (warnings.length === 0) return undefined;
  if (warnings.length === 1) return { title: `${label}: ${warnings[0]}` };
  const shown = warnings.slice(0, MAX_TOAST_WARNINGS).map((warning) => `• ${warning}`);
  const rest = warnings.length - MAX_TOAST_WARNINGS;
  if (rest > 0) shown.push(`…and ${rest} more warning${rest === 1 ? '' : 's'}`);
  return { title: `${label}: ${warnings.length} warnings`, description: shown.join('\n') };
}
