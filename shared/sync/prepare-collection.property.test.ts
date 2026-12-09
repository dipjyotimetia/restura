import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection, CollectionItem, HttpRequest } from '../types';
import { prepareCollectionForSync } from './prepare-collection';

/**
 * Every sync / share channel goes through prepareCollectionForSync (ADR 0047).
 * Property: whatever inline secrets a collection holds, none of them reaches
 * the directory layout, the bundled file or the redacted collection.
 */

const runs = { numRuns: 60 };
// Secrets carry a marker that cannot occur in generated names/URLs, so a
// substring hit can only be a leaked secret.
const secret = fc.stringMatching(/^[A-Za-z0-9]{10,24}$/).map((s) => `SECRETVAL${s}`);
const text = fc.stringMatching(/^[a-z][a-z0-9 ]{0,11}$/);

const auth: fc.Arbitrary<AuthConfig> = fc.oneof(
  secret.map((token) => ({ type: 'bearer' as const, bearer: { token } })),
  fc
    .tuple(text, secret)
    .map(([username, password]) => ({ type: 'basic' as const, basic: { username, password } })),
  secret.map((value) => ({
    type: 'api-key' as const,
    apiKey: { key: 'X-Api-Key', value, in: 'header' as const },
  })),
  fc.tuple(secret, secret).map(([accessToken, refreshToken]) => ({
    type: 'oauth2' as const,
    oauth2: { accessToken, refreshToken },
  })),
  secret.map((token) => ({
    type: 'bearer' as const,
    bearer: { token: { kind: 'inline' as const, value: token } },
  }))
) as fc.Arbitrary<AuthConfig>;

const request: fc.Arbitrary<HttpRequest> = fc.record({
  id: text,
  name: text,
  type: fc.constant('http' as const),
  method: fc.constantFrom('GET', 'POST') as fc.Arbitrary<HttpRequest['method']>,
  url: text.map((p) => `https://api.example.test/${p.replaceAll(' ', '')}`),
  headers: fc.constant([]),
  params: fc.constant([]),
  body: fc.constant({ type: 'none' as const }),
  auth,
});

const item: fc.Arbitrary<CollectionItem> = fc.record({
  id: text,
  name: text,
  type: fc.constant('request' as const),
  request,
}) as fc.Arbitrary<CollectionItem>;

const folder: fc.Arbitrary<CollectionItem> = fc.record({
  id: text,
  name: text,
  type: fc.constant('folder' as const),
  auth,
  items: fc.array(item, { maxLength: 3 }),
}) as fc.Arbitrary<CollectionItem>;

const collection: fc.Arbitrary<Collection> = fc.record({
  id: text,
  name: text,
  auth,
  variables: fc.array(
    fc.record({
      id: text,
      key: fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/),
      value: secret,
      enabled: fc.constant(true),
      secret: fc.constant(true),
    }),
    { maxLength: 3 }
  ),
  items: fc.array(fc.oneof(item, folder), { minLength: 1, maxLength: 4 }),
});

function inlineSecrets(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (value.startsWith('SECRETVAL')) out.push(value);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) inlineSecrets(child, out);
  }
  return out;
}

describe('prepareCollectionForSync', () => {
  it('never emits an inline secret value in any output form', () => {
    fc.assert(
      fc.property(collection, (input) => {
        const secrets = inlineSecrets(input);
        const prepared = prepareCollectionForSync(input);
        const outputs = [
          ...Object.values(prepared.files),
          prepared.bundled,
          JSON.stringify(prepared.collection),
        ];
        for (const output of outputs) {
          for (const value of secrets) expect(output).not.toContain(value);
          expect(output).not.toContain('SECRETVAL');
        }
        expect(prepared.redactedCount).toBeGreaterThan(0);
      }),
      runs
    );
  });

  it('keeps handle references and does not mutate the input', () => {
    const input: Collection = {
      id: 'c',
      name: 'Handles',
      auth: { type: 'bearer', bearer: { token: { kind: 'handle', id: 'h-1', label: 'prod' } } },
      items: [],
    };
    const before = structuredClone(input);
    const prepared = prepareCollectionForSync(input);
    expect(input).toEqual(before);
    expect(prepared.redactedCount).toBe(0);
    expect(prepared.collection.auth).toEqual(input.auth);
    expect(Object.keys(prepared.files)).toMatchInlineSnapshot(`
      [
        "opencollection.yml",
      ]
    `);
  });
});
