/**
 * `SecretValue` aliases `ProtocolSecretValue`. The Zod schema in
 * `shared/protocol/secret-value-schema.ts` is still a hand-written runtime
 * mirror (its inferred output disagrees with `exactOptionalPropertyTypes`),
 * so these tests assert that every shape the alias can produce parses, and
 * that malformed shapes are rejected.
 */

import {
  isProtocolSecretHandle,
  protocolSecretValueSchema,
} from '@shared/protocol/secret-value-schema';
import type { ProtocolSecretValue } from '@shared/protocol/types';
import {
  externalSecret,
  handleSecret,
  inlineSecret,
  type SecretValue,
  secretValueSchema,
} from '@shared/secrets/secret-ref';
import { describe, expect, it } from 'vitest';

describe('SecretValue / ProtocolSecretValue structural parity', () => {
  it('every renderer-shaped SecretValue parses against the protocol schema', () => {
    const samples: SecretValue[] = [
      'plain-string',
      '',
      inlineSecret('hello'),
      inlineSecret(''),
      handleSecret('uuid-1'),
      handleSecret('uuid-2', 'AWS prod'),
      externalSecret({
        provider: 'aws-secrets-manager',
        profileId: 'engineering-prod',
        secretId: 'restura/payments/token',
        selector: 'AWSCURRENT',
        label: 'Payments token',
      }),
    ];
    for (const s of samples) {
      const result = protocolSecretValueSchema.safeParse(s);
      expect(result.success).toBe(true);
    }
  });

  it('every protocol-shaped value parses against the renderer schema', () => {
    const samples: ProtocolSecretValue[] = [
      'plain-string',
      { kind: 'inline', value: 'hello' },
      { kind: 'handle', id: 'uuid-1' },
      { kind: 'handle', id: 'uuid-2', label: 'AWS prod' },
      {
        kind: 'external',
        provider: 'google-secret-manager',
        profileId: 'ci-workload',
        secretId: 'projects/restura/secrets/api-token',
        selector: '42',
        label: 'CI API token',
      },
    ];
    for (const s of samples) {
      const result = secretValueSchema.safeParse(s);
      expect(result.success).toBe(true);
    }
  });

  it('handle predicate agrees on the canonical shape', () => {
    const handle = handleSecret('uuid-1', 'AWS prod');
    expect(isProtocolSecretHandle(handle)).toBe(true);
    expect(isProtocolSecretHandle(inlineSecret('hi'))).toBe(false);
    expect(isProtocolSecretHandle('plain')).toBe(false);
  });

  it('rejects the same malformed shapes on both schemas', () => {
    const bad: unknown[] = [
      42,
      null,
      undefined,
      [],
      { kind: 'inline' }, // missing value
      { kind: 'handle' }, // missing id
      { kind: 'external', provider: 'aws-secrets-manager' }, // missing reference fields
      { kind: 'external', provider: 'untrusted-provider', profileId: 'p', secretId: 's' },
      { kind: 'unknown', foo: 'bar' },
    ];
    for (const v of bad) {
      expect(secretValueSchema.safeParse(v).success).toBe(false);
      expect(protocolSecretValueSchema.safeParse(v).success).toBe(false);
    }
  });
});
