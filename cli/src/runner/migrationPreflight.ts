import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fromPostman, type LoadedCollection } from './collectionLoader.js';
import { importPostmanFolder, importReportSize, loadPostmanFile } from './postmanImport.js';

type Reason =
  | 'runtime-refusal'
  | 'runtime-skip'
  | 'possible-unsupported-script-bridge'
  | 'script-behavior-unknown'
  | 'environment-required'
  | 'baseline-not-run'
  | 'import-diagnostic';

interface Item {
  id: string;
  status: 'candidate' | 'blocked' | 'unknown';
  reason: Reason;
}

export interface MigrationPreflightReport {
  schemaVersion: 1;
  format: 'postman-v2' | 'postman-v3';
  target: 'cli';
  verification: 'not-verified';
  verdict: 'blocked' | 'not-verified';
  /** Positions in loader results, not stable Postman source IDs. */
  identity: 'normalised-position';
  totals: { requests: number; runtimeSkips: number; importDiagnostics: number; verified: 0 };
  items: Item[];
}

const UNSUPPORTED_BRIDGE = /\b(?:pm|rs)\s*\.\s*(?:sendRequest|cookies|vault)\b/u;

export function analyseMigration(
  loaded: LoadedCollection & { format: MigrationPreflightReport['format'] }
): MigrationPreflightReport {
  const items: Item[] = loaded.requests.map(
    ({ blocked, request, secretVariableNames, privateVariableNames }, index) => {
      const id = `request:${index + 1}`;
      if (blocked) return { id, status: 'blocked', reason: 'runtime-refusal' };
      const scripts = [request.preRequestScript, request.testScript].filter(Boolean);
      if (scripts.some((script) => UNSUPPORTED_BRIDGE.test(script ?? ''))) {
        return { id, status: 'unknown', reason: 'possible-unsupported-script-bridge' };
      }
      if (scripts.length > 0) return { id, status: 'unknown', reason: 'script-behavior-unknown' };
      if (secretVariableNames?.length || privateVariableNames?.length) {
        return { id, status: 'unknown', reason: 'environment-required' };
      }
      return { id, status: 'candidate', reason: 'baseline-not-run' };
    }
  );
  const runtimeSkips = loaded.skipped?.length ?? 0;
  const importDiagnostics = loaded.importReport ? importReportSize(loaded.importReport) : 0;
  for (let i = 0; i < runtimeSkips; i++) {
    items.push({ id: `skip:${i + 1}`, status: 'blocked', reason: 'runtime-skip' });
  }
  for (let i = 0; i < importDiagnostics; i++) {
    items.push({ id: `import:${i + 1}`, status: 'unknown', reason: 'import-diagnostic' });
  }
  return {
    schemaVersion: 1,
    format: loaded.format,
    target: 'cli',
    verification: 'not-verified',
    verdict: items.some(({ status }) => status === 'blocked') ? 'blocked' : 'not-verified',
    identity: 'normalised-position',
    totals: { requests: loaded.requests.length, runtimeSkips, importDiagnostics, verified: 0 },
    items,
  };
}

/** Read through one descriptor, never more than cap + 1 bytes. */
async function readStaticInput(
  path: string,
  cap: number,
  identity: { dev: number; ino: number }
): Promise<Buffer> {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(path, flags);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.dev !== identity.dev ||
      info.ino !== identity.ino ||
      info.size > cap
    ) {
      throw new Error('Invalid local Postman input');
    }
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= cap) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, cap - total + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) return Buffer.concat(chunks, total);
      total += bytesRead;
      chunks.push(chunk.subarray(0, bytesRead));
    }
    throw new Error('Invalid local Postman input');
  } finally {
    await handle.close();
  }
}

export async function inspectPostmanMigration(source: string): Promise<MigrationPreflightReport> {
  // Accept a repository-relative local path only. Do not try a share, remote
  // resolver or ordinary collection fallback. CWD is the caller's input root.
  const root = await realpath(process.cwd());
  if (!source || isAbsolute(source) || source.includes(':') || source.includes('\0')) {
    throw new Error('Invalid local Postman input');
  }
  const target = resolve(root, source);
  const offset = relative(root, target);
  if (offset === '..' || offset.startsWith('../') || offset.startsWith('..\\')) {
    throw new Error('Invalid local Postman input');
  }
  const info = await lstat(target);
  if (info.isSymbolicLink() || (await realpath(target)) !== target) {
    throw new Error('Invalid local Postman input');
  }
  const parsed = info.isDirectory()
    ? await importPostmanFolder(target)
    : info.isFile()
      ? await loadPostmanFile(target, {}, (path, cap) => readStaticInput(path, cap, info))
      : null;
  if (!parsed) throw new Error('Invalid local Postman input');
  if (parsed.report.skippedSymlinks?.length) throw new Error('Invalid local Postman input');
  const loaded = fromPostman(parsed.collection, parsed.report, false);
  return analyseMigration({
    ...loaded,
    format: loaded.format === 'postman-v3' ? 'postman-v3' : 'postman-v2',
  });
}

export function formatMigrationMarkdown(report: MigrationPreflightReport): string {
  return [
    '# Postman migration preflight',
    '',
    `Target: CLI · Source: ${report.format} · Verdict: ${report.verdict}`,
    '',
    `Loaded requests: ${report.totals.requests} · Runtime skips: ${report.totals.runtimeSkips} · Import diagnostics: ${report.totals.importDiagnostics} · Verified checks: 0`,
    '',
    'Static inspection only. IDs refer to normalised report positions, not source assertion IDs.',
    '',
    '| Position | Status | Reason |',
    '| --- | --- | --- |',
    ...report.items.map(({ id, status, reason }) => `| ${id} | ${status} | ${reason} |`),
    '',
  ].join('\n');
}
