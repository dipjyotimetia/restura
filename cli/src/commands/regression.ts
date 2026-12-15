import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join, parse, resolve, sep } from 'node:path';
import {
  canonicalHttpAssertions,
  canonicalHttpObservation,
  evaluateHttpRegressionCase,
  HTTP_REGRESSION_MAX_BYTES,
  type HttpRegressionAssertionResult,
  type HttpRegressionCaseError,
  parseHttpRegressionCase,
} from '@shared/regression/http-case';
import {
  canonicalJourneyObservation,
  evaluateJourney,
  type JourneySource,
  parseJourneyCase,
} from '@shared/regression/journey-case';
import type { Command } from 'commander';

type NotVerifiedReason =
  | 'journey-incomplete'
  | HttpRegressionCaseError
  | 'local-file-required'
  | 'unreadable-case'
  | 'oversize-case'
  | 'invalid-json'
  | 'invalid-number'
  | 'digest-mismatch';
type VerifiedReport = {
  verdict: 'pass' | 'assertion-failed';
  caseId: string;
  revision: number;
  observationDigest: string;
  assertionDigest: string;
  assertions: HttpRegressionAssertionResult[];
};
type JourneyReport = {
  verdict: 'pass' | 'assertion-failed';
  kind: 'journey';
  caseId: string;
  revision: number;
  observationDigest: string;
  assertionDigest: string;
  failedSources: readonly JourneySource[];
};
type OfflineOutcome =
  | VerifiedReport
  | JourneyReport
  | { verdict: 'not-verified'; reason: NotVerifiedReason };

function verifyJourneyDocument(document: unknown): OfflineOutcome {
  const parsed = parseJourneyCase(document);
  if (!parsed) return { verdict: 'not-verified', reason: 'invalid-case' };
  const observationDigest = createHash('sha256')
    .update(canonicalJourneyObservation(parsed.observation), 'utf8')
    .digest('hex');
  if (parsed.observationDigest !== observationDigest) {
    return { verdict: 'not-verified', reason: 'digest-mismatch' };
  }
  const evidence = evaluateJourney(parsed.observation);
  if (evidence.status === 'not_verified') {
    return { verdict: 'not-verified', reason: 'journey-incomplete' };
  }
  return {
    verdict: evidence.status === 'passed' ? 'pass' : 'assertion-failed',
    kind: 'journey',
    caseId: parsed.caseId,
    revision: parsed.revision,
    observationDigest,
    assertionDigest: createHash('sha256')
      .update(
        JSON.stringify(['journey-v1:exactly-one:http,kafka,sse', parsed.observation.correlation])
      )
      .digest('hex'),
    failedSources: evidence.status === 'failed' ? evidence.sources : [],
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

export async function verifyOfflineCase(path: string): Promise<OfflineOutcome> {
  const input = await readBoundedCase(path);
  if (!input.ok) return { verdict: 'not-verified', reason: input.reason };
  let document: unknown;
  let invalidNumber = false;
  try {
    document = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(input.bytes),
      (_key: string, value: unknown, context?: { source?: string }) => {
        if (
          typeof value === 'number' &&
          (!Number.isSafeInteger(value) || !/^(?:0|-?[1-9][0-9]*)$/.test(context?.source ?? ''))
        ) {
          // Check the original token, not only Number: a decimal or exponent
          // can round to a safe integer before the reviver receives it.
          invalidNumber = true;
        }
        return value;
      }
    );
  } catch {
    return { verdict: 'not-verified', reason: 'invalid-json' };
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
  const digest = createHash('sha256')
    .update(canonicalHttpObservation(regressionCase.observation), 'utf8')
    .digest('hex');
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
    assertionDigest: createHash('sha256')
      .update(canonicalHttpAssertions(regressionCase.assertions), 'utf8')
      .digest('hex'),
    assertions,
  };
}

export function registerRegressionCommand(program: Command): void {
  program
    .command('regression')
    .description('Evaluate saved regression fixtures without networking')
    .command('verify <case-file>')
    .description('Verify one local HTTP or synthetic journey case and emit JSON evidence')
    .action(async (path: string) => {
      const result = await verifyOfflineCase(path);
      process.stdout.write(
        `${JSON.stringify({
          schemaVersion: 1,
          mode: 'offline-fixture',
          executionId: randomUUID(),
          ...result,
        })}\n`
      );
      process.exitCode =
        result.verdict === 'pass' ? 0 : result.verdict === 'assertion-failed' ? 1 : 2;
    });
}
