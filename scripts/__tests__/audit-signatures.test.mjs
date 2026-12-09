import assert from 'node:assert/strict';
import test from 'node:test';
import { attemptEnv, isTransient } from '../audit-signatures.mjs';

test('retries the registry "OK" body fault seen on main', () => {
  assert.equal(
    isTransient(
      'npm error code FETCH_ERROR\nnpm error invalid json response body at https://registry.npmjs.org/-/npm/v1/attestations/workerd@1.20261123.1 reason: Unexpected token \'O\', "OK\n" is not valid JSON'
    ),
    true
  );
});

test('retries network and 5xx/429 registry errors', () => {
  for (const s of [
    'npm error code ETIMEDOUT',
    'npm error code ECONNRESET',
    'npm error code E503',
    'npm error code E429',
  ]) {
    assert.equal(isTransient(s), true, s);
  }
});

test('does not retry a real signature or attestation failure', () => {
  assert.equal(
    isTransient(
      'audited 1314 packages\n1 package has an invalid registry signature:\n\nfoo@1.0.0 (https://registry.npmjs.org/)'
    ),
    false
  );
  assert.equal(
    isTransient(
      '2 packages have missing registry signatures but the registry is providing signing keys'
    ),
    false
  );
  assert.equal(isTransient('npm error code EINTEGRITY'), false);
});

test('retries bypass the npm cache that may hold a poisoned attestation body', () => {
  const base = { PATH: '/bin', npm_config_cache: '/home/runner/.npm' };
  assert.equal(attemptEnv(1, base, undefined), base);
  const retry = attemptEnv(2, base, '/tmp/audit-signatures-cache-x');
  assert.equal(retry.npm_config_cache, '/tmp/audit-signatures-cache-x');
  assert.equal(retry.PATH, '/bin');
  assert.equal(base.npm_config_cache, '/home/runner/.npm');
});
