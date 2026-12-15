import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  canonicalHttpAssertions,
  canonicalHttpObservation,
  evaluateHttpRegressionCase,
  HTTP_REGRESSION_MAX_BYTES,
  type HttpRegressionAssertionResult,
  type HttpRegressionCaseError,
  parseHttpRegressionCase,
} from '@shared/regression/http-case';
import type { Command } from 'commander';

type NotVerifiedReason =
  | HttpRegressionCaseError
  | 'local-file-required'
  | 'unreadable-case'
  | 'oversize-case'
  | 'invalid-json'
  | 'digest-mismatch';
type VerifiedReport = {
  verdict: 'pass' | 'assertion-failed';
  caseId: string;
  revision: number;
  observationDigest: string;
  assertionDigest: string;
  assertions: HttpRegressionAssertionResult[];
};
type OfflineOutcome = VerifiedReport | { verdict: 'not-verified'; reason: NotVerifiedReason };

async function readBoundedCase(
  path: string
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: NotVerifiedReason }> {
  // Only a local regular-file path: no URL, stdin, device, FIFO or UNC source.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(path);
  const isDrivePath = process.platform === 'win32' && /^[a-z]:[\\/]/i.test(path);
  if (path === '-' || /^[\\/]{2}/.test(path) || (hasScheme && !isDrivePath)) {
    return { ok: false, reason: 'local-file-required' };
  }

  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return { ok: false, reason: 'local-file-required' };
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
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.bytes));
  } catch {
    return { verdict: 'not-verified', reason: 'invalid-json' };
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
    .description('Verify one local HTTP regression case and emit JSON evidence')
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
