// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const HANDLES: Record<string, string> = { 'h-a': 's3cr"et', 'h-b': 'plain-b' };
vi.mock('../security/secret-handle-store', () => ({
  unwrapSecretValueMain: (v: unknown): string | undefined => {
    const ref = v as { kind?: string; id?: string } | undefined;
    return ref?.kind === 'handle' && ref.id ? HANDLES[ref.id] : undefined;
  },
}));
vi.mock('../security/external-secret-providers', () => ({
  desktopExternalSecretResolver: { resolve: vi.fn() },
}));

import {
  mapStringsDeep,
  redactBase64,
  redactDeep,
  resolveSecretSubstitution,
  secretVariableError,
} from '../security/secret-substitution';
import { createSecretRedactor } from '../security/ws-handshake-auth';

const a = { kind: 'handle' as const, id: 'h-a' };
const b = { kind: 'handle' as const, id: 'h-b' };

describe('resolveSecretSubstitution (#890)', () => {
  it('is the identity when no secret variable was passed', async () => {
    for (const vars of [undefined, {}]) {
      const sub = await resolveSecretSubstitution(vars);
      expect(sub.active).toBe(false);
      expect(sub.text('{{a}}')).toBe('{{a}}');
      const value = { k: ['{{a}}'] };
      expect(sub.deep(value)).toBe(value);
      expect(sub.secrets).toEqual([]);
    }
  });

  it('substitutes text (JSON-aware on request) and every string and key of a value', async () => {
    const sub = await resolveSecretSubstitution({ a, b });
    expect(sub.active).toBe(true);
    expect(sub.text('{{a}}/{{b}}/{{c}}')).toBe('s3cr"et/plain-b/{{c}}');
    expect(sub.text('{"k":"{{a}}"}', { json: true })).toBe('{"k":"s3cr\\"et"}');
    const bytes = new Uint8Array([1, 2]);
    const out = sub.deep({ '{{b}}': ['{{a}}', 7, null, bytes], n: { m: '{{b}}' } });
    expect(out).toEqual({ 'plain-b': ['s3cr"et', 7, null, bytes], n: { m: 'plain-b' } });
    expect(((out as Record<string, unknown>)['plain-b'] as unknown[])[3]).toBe(bytes);
    expect(sub.secrets).toEqual(expect.arrayContaining(['s3cr"et', 'plain-b', 's3cr\\"et']));
  });

  it('names the variable, never a value, when a secret is unavailable', async () => {
    const error = await resolveSecretSubstitution({ a, gone: { kind: 'handle', id: 'x' } }).catch(
      (e: unknown) => e
    );
    expect(secretVariableError(error)).toMatch(/^Secret variable unavailable: .*"gone"/);
    expect(secretVariableError(error)).not.toContain('s3cr');
    expect(secretVariableError('nope')).toBe('Secret variable unavailable: unknown error');
  });

  it('stops before substituting once aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(resolveSecretSubstitution({ a }, controller.signal)).rejects.toThrow();
  });
});

describe('mapStringsDeep', () => {
  it('keeps a __proto__ key an own property and stops at the depth limit', () => {
    const parsed = JSON.parse('{"__proto__":{"x":"v"}}') as Record<string, unknown>;
    const out = mapStringsDeep(parsed, (s) => s.toUpperCase());
    expect(Object.hasOwn(out, '__PROTO__')).toBe(true);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    let deep: unknown = 'leaf';
    for (let i = 0; i < 70; i++) deep = [deep];
    expect(JSON.stringify(mapStringsDeep(deep, () => 'X'))).toContain('leaf');
    class Box {
      v = 'keep';
    }
    const box = new Box();
    expect(mapStringsDeep(box, () => 'X')).toBe(box);
  });
});

describe('redactDeep / redactBase64', () => {
  const redact = createSecretRedactor(['tok-s3cret']);

  it('scrubs strings, keys and the bytes of $binary markers', () => {
    const marker = { $binary: Buffer.from('id tok-s3cret').toString('base64') };
    const clean = { $binary: Buffer.from([0xff, 0x00]).toString('base64') };
    const out = redactDeep({ 'tok-s3cret': ['x tok-s3cret', 1, marker, clean] }, redact);
    expect(out).toEqual({
      '[redacted]': [
        'x [redacted]',
        1,
        { $binary: Buffer.from('id [redacted]').toString('base64') },
        clean,
      ],
    });
  });

  it('leaves non-plain objects, deep values and clean base64 byte-for-byte', () => {
    const date = new Date(0);
    expect(redactDeep(date, redact)).toBe(date);
    let deep: unknown = 'tok-s3cret';
    for (let i = 0; i < 70; i++) deep = [deep];
    expect(JSON.stringify(redactDeep(deep, redact))).toContain('tok-s3cret');
    expect(redactBase64('AAEC', redact)).toBe('AAEC');
    expect(redactDeep({ $binary: 3 }, redact)).toEqual({ $binary: 3 });
  });
});
