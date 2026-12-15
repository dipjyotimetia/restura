import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join, parse, resolve, sep } from 'node:path';
import {
  evaluateHttpRegressionCase,
  HTTP_REGRESSION_MAX_BYTES,
  type HttpRegressionAssertionResult,
  type HttpRegressionCaseError,
  httpAssertionsDigest,
  httpObservationDigest,
  parseHttpRegressionCase,
} from '@shared/regression/http-case';
import {
  evaluateJourneyCase,
  type JourneyAssertionResult,
  type JourneyCaseError,
  journeyAssertionsDigest,
  journeyObservationDigest,
  journeyVerdict,
  parseJourneyCase,
} from '@shared/regression/journey-case';
import type { Command, CommanderError } from 'commander';

type NotVerifiedReason =
  | HttpRegressionCaseError
  | JourneyCaseError
  | 'journey-not-verified'
  | 'local-file-required'
  | 'unreadable-case'
  | 'oversize-case'
  | 'invalid-json'
  | 'duplicate-key'
  | 'invalid-number'
  | 'digest-mismatch'
  | 'usage-error';
type VerifiedReport = {
  verdict: 'pass' | 'assertion-failed';
  caseId: string;
  revision: number;
  observationDigest: string;
  assertionDigest: string;
  assertions: HttpRegressionAssertionResult[];
};
/** Carries source IDs and per-assertion results, never observations or correlation values. */
type JourneyReport = {
  verdict: 'pass' | 'assertion-failed' | 'not-verified';
  reason?: 'journey-not-verified';
  kind: 'journey';
  caseId: string;
  revision: number;
  observationDigest: string;
  assertionDigest: string;
  assertions: JourneyAssertionResult[];
};
type OfflineOutcome =
  | VerifiedReport
  | JourneyReport
  | { verdict: 'not-verified'; reason: NotVerifiedReason };

async function verifyJourneyDocument(document: unknown): Promise<OfflineOutcome> {
  const parsed = parseJourneyCase(document);
  if (!parsed.ok) return { verdict: 'not-verified', reason: parsed.reason };
  const journey = parsed.value;
  const observationDigest = await journeyObservationDigest(journey.observation);
  if (journey.observationDigest !== observationDigest) {
    return { verdict: 'not-verified', reason: 'digest-mismatch' };
  }
  const assertions = evaluateJourneyCase(journey);
  const verdict = journeyVerdict(assertions);
  return {
    verdict,
    ...(verdict === 'not-verified' ? { reason: 'journey-not-verified' as const } : {}),
    kind: 'journey',
    caseId: journey.caseId,
    revision: journey.revision,
    observationDigest,
    assertionDigest: await journeyAssertionsDigest(journey.assertions),
    assertions,
  };
}

/**
 * Reject symbolic aliases, including symlinked parent directories, before open.
 * This is not a filesystem sandbox: trusted local roots and OS egress controls
 * are still necessary for hostile filesystems, remote mounts and device policy.
 */
async function localCaseFile(path: string) {
  const absolute = resolve(path);
  const { root } = parse(absolute);
  const parts = absolute.slice(root.length).split(sep);
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const ancestor = await lstat(current);
    if (!ancestor.isDirectory() || ancestor.isSymbolicLink()) return null;
  }
  const stat = await lstat(absolute);
  return stat.isFile() && !stat.isSymbolicLink() ? { absolute, stat } : null;
}

async function readBoundedCase(
  path: string
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: NotVerifiedReason }> {
  // Only a local regular-file path: no URL, stdin, device, FIFO or UNC source.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(path);
  const isDrivePath = process.platform === 'win32' && /^[a-z]:[\\/]/i.test(path);
  if (path.length > 4096 || path === '-' || /^[\\/]{2}/.test(path) || (hasScheme && !isDrivePath)) {
    return { ok: false, reason: 'local-file-required' };
  }

  try {
    const candidate = await localCaseFile(path);
    if (!candidate) return { ok: false, reason: 'local-file-required' };
    const file = await open(
      candidate.absolute,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.dev !== candidate.stat.dev || stat.ino !== candidate.stat.ino) {
        return { ok: false, reason: 'local-file-required' };
      }
      if (stat.size > HTTP_REGRESSION_MAX_BYTES) return { ok: false, reason: 'oversize-case' };
      const bytes = new Uint8Array(HTTP_REGRESSION_MAX_BYTES + 1);
      let length = 0;
      // Stat alone is insufficient: enforce the limit even if the file grows.
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      return length > HTTP_REGRESSION_MAX_BYTES
        ? { ok: false, reason: 'oversize-case' }
        : { ok: true, bytes: bytes.subarray(0, length) };
    } finally {
      await file.close();
    }
  } catch {
    return { ok: false, reason: 'unreadable-case' };
  }
}

/**
 * JSON.parse keeps the last of two equal keys, so a hand-edited case could
 * carry a visible value that is not the one verified. The text has already
 * parsed, so a small scan of object keys is enough; keys are compared decoded.
 */
function hasDuplicateKey(text: string): boolean {
  const objects: Array<Set<string> | null> = [];
  let expectKey = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      let end = index + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      const keys = objects.at(-1);
      if (expectKey && keys) {
        const key = JSON.parse(text.slice(index, end + 1)) as string;
        if (keys.has(key)) return true;
        keys.add(key);
        expectKey = false;
      }
      index = end;
    } else if (char === '{') {
      objects.push(new Set());
      expectKey = true;
    } else if (char === '[') {
      objects.push(null);
      expectKey = false;
    } else if (char === '}' || char === ']') {
      objects.pop();
      expectKey = false;
    } else if (char === ',') {
      expectKey = objects.at(-1) != null;
    }
  }
  return false;
}

export async function verifyOfflineCase(path: string): Promise<OfflineOutcome> {
  const input = await readBoundedCase(path);
  if (!input.ok) return { verdict: 'not-verified', reason: input.reason };
  let document: unknown;
  let text: string;
  let invalidNumber = false;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
    document = JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
      if (
        typeof value === 'number' &&
        (!Number.isSafeInteger(value) || !/^(?:0|-?[1-9][0-9]*)$/.test(context?.source ?? ''))
      ) {
        // Check the original token, not only Number: a decimal or exponent
        // can round to a safe integer before the reviver receives it.
        invalidNumber = true;
      }
      return value;
    });
  } catch {
    return { verdict: 'not-verified', reason: 'invalid-json' };
  }
  if (hasDuplicateKey(text)) return { verdict: 'not-verified', reason: 'duplicate-key' };
  // A newer schema may use number forms v1 refuses: report the version first.
  if (
    typeof document === 'object' &&
    document !== null &&
    'schemaVersion' in document &&
    typeof document.schemaVersion === 'number' &&
    document.schemaVersion !== 1
  ) {
    return { verdict: 'not-verified', reason: 'unsupported-schema' };
  }
  if (invalidNumber) return { verdict: 'not-verified', reason: 'invalid-number' };
  if (
    typeof document === 'object' &&
    document !== null &&
    'kind' in document &&
    document.kind === 'journey'
  ) {
    return verifyJourneyDocument(document);
  }
  const parsed = parseHttpRegressionCase(document);
  if (!parsed.ok) return { verdict: 'not-verified', reason: parsed.reason };

  const regressionCase = parsed.value;
  const digest = await httpObservationDigest(regressionCase.observation);
  if (digest !== regressionCase.observationDigest) {
    return { verdict: 'not-verified', reason: 'digest-mismatch' };
  }
  const assertions = evaluateHttpRegressionCase(regressionCase);
  return {
    verdict: assertions.some(({ verdict }) => verdict === 'assertion-failed')
      ? 'assertion-failed'
      : 'pass',
    caseId: regressionCase.caseId,
    revision: regressionCase.revision,
    observationDigest: digest,
    assertionDigest: await httpAssertionsDigest(regressionCase.assertions),
    assertions,
  };
}

function writeReport(result: OfflineOutcome): void {
  process.stdout.write(
    `${JSON.stringify({
      schemaVersion: 1,
      mode: 'offline-fixture',
      executionId: randomUUID(),
      ...result,
    })}\n`
  );
}

/**
 * Commander exits 1 on a usage error, which here means "assertion failed".
 * A missing or extra argument, an unknown option or a bare `regression`
 * verified nothing, so report it as not verified and exit 2. Help and
 * version (exit 0) keep commander's own behaviour.
 */
function usageErrorExit(error: CommanderError): void {
  if (error.exitCode === 0) return;
  writeReport({ verdict: 'not-verified', reason: 'usage-error' });
  process.exit(2);
}

export function registerRegressionCommand(program: Command): void {
  program
    .command('regression')
    .description('Evaluate saved regression fixtures without networking')
    // Set before adding `verify` so the subcommand inherits it.
    .exitOverride(usageErrorExit)
    .command('verify <case-file>')
    .description('Verify one local HTTP or synthetic journey case and emit JSON evidence')
    .action(async (path: string) => {
      const result = await verifyOfflineCase(path);
      writeReport(result);
      process.exitCode =
        result.verdict === 'pass' ? 0 : result.verdict === 'assertion-failed' ? 1 : 2;
    });
}
