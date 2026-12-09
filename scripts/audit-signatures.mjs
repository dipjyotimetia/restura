#!/usr/bin/env node
// `npm audit signatures` with retries for transient registry faults only.
//
// The npm attestations endpoint intermittently answers with a bare `OK` body
// instead of JSON, which npm reports as FETCH_ERROR / "invalid json response
// body" and fails the job (seen on main for workerd and @smithy/core, Dec
// 2026). The bad body is sticky for a given URL from the runners for a minute
// or more (likely a cached edge response): on PR #1400 four attempts over
// ~50s all failed for @smithy/core while the same URL served valid JSON
// elsewhere. So the backoff spans several minutes (15s doubling, 5 attempts,
// ~4 min worst case; release and extension jobs have 15 min timeouts).
//
// Why the bad body was "sticky": pacote fetches attestations through npm's
// HTTP cache (make-fetch-happen), which stores the 200 response *before*
// `res.json()` parses it, and the registry sends `max-age` of a year. So one
// bad `OK` from the CDN edge was replayed from ~/.npm/_cacache on every retry
// and the network was never asked again (v1.21.0 release: all 5 attempts
// failed on electron-publish@26.18.0 while the URL served JSON elsewhere).
// Each retry therefore runs against a fresh, throwaway npm cache.
//
// Those faults are retried; anything else — including a
// missing or invalid signature/attestation — fails on the first attempt, so
// the supply-chain check is not weakened.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_ATTEMPTS = Number(process.env.AUDIT_SIGNATURES_ATTEMPTS ?? 5);
const BASE_DELAY_MS = Number(process.env.AUDIT_SIGNATURES_DELAY_MS ?? 15000);

// Network/registry-side failures. A real verification failure prints
// "invalid"/"missing" signature or attestation counts and exits 1 without
// any of these codes.
export const TRANSIENT =
  /\b(FETCH_ERROR|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|E429|E5\d\d)\b|invalid json response body|socket hang up|network timeout/i;

export function isTransient(output) {
  return TRANSIENT.test(output);
}

// Env for one attempt. Retries get an empty npm cache so a poisoned cached
// attestation response cannot be replayed; the first attempt keeps the job's
// normal cache.
export function attemptEnv(attempt, baseEnv, cacheDir) {
  if (attempt === 1 || !cacheDir) return baseEnv;
  return { ...baseEnv, npm_config_cache: cacheDir };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function main() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const cacheDir =
      attempt === 1 ? undefined : mkdtempSync(join(tmpdir(), 'audit-signatures-cache-'));
    let r;
    try {
      r = spawnSync(npm, ['audit', 'signatures'], {
        encoding: 'utf8',
        shell: process.platform === 'win32',
        env: attemptEnv(attempt, process.env, cacheDir),
      });
    } finally {
      if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
    }
    process.stdout.write(r.stdout ?? '');
    process.stderr.write(r.stderr ?? '');
    if (r.status === 0) return 0;

    const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}\n${r.error?.message ?? ''}`;
    if (!isTransient(output)) {
      console.error(
        'audit-signatures: verification failed (not a transient registry error); not retrying.'
      );
      return r.status ?? 1;
    }
    if (attempt === MAX_ATTEMPTS) {
      console.error(`audit-signatures: registry still failing after ${MAX_ATTEMPTS} attempts.`);
      return r.status ?? 1;
    }
    const delay = BASE_DELAY_MS * 2 ** (attempt - 1);
    console.error(
      `audit-signatures: transient registry error (attempt ${attempt}/${MAX_ATTEMPTS}); retrying in ${delay / 1000}s…`
    );
    sleep(delay);
  }
  return 1;
}

// pathToFileURL, not a `file://` template: on Windows argv[1] has backslashes
// and a drive letter, so the template never matched and the check was skipped.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exit(main());
}
