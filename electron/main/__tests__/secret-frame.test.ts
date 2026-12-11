// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

// Fake secret store: only "main" maps a handle id to plaintext.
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

import { materializeSecretText } from '../security/secret-frame';
import { createGrowingSecretRedactor } from '../security/ws-handshake-auth';

const a = { kind: 'handle' as const, id: 'h-a' };
const b = { kind: 'handle' as const, id: 'h-b' };

describe('materializeSecretText (#890)', () => {
  it('substitutes only the SecretRef-backed tokens it was given', async () => {
    const out = await materializeSecretText('{{a}} {{ b }} {{other}}', { a, b });
    expect(out.text).toBe('s3cr"et plain-b {{other}}');
    expect(out.secrets).toEqual(expect.arrayContaining(['s3cr"et', 'plain-b']));
  });

  it('JSON-escapes inside string literals and nowhere else', async () => {
    const out = await materializeSecretText('{"k":"{{a}}","n":{{b}}}', { a, b }, { json: true });
    expect(out.text).toBe('{"k":"s3cr\\"et","n":plain-b}');
    // The escaped form is scrubbed too: a server echoing the JSON returns it.
    expect(out.secrets).toContain('s3cr\\"et');
  });

  it('names the variable, never a value, when a secret is unavailable', async () => {
    const error = await materializeSecretText('{{x}}', {
      x: { kind: 'handle', id: 'missing' },
      a,
    }).catch((e: Error) => e);
    expect(String(error)).toContain('"x"');
    expect(String(error)).not.toContain('s3cr');
  });
});

describe('createGrowingSecretRedactor (#890)', () => {
  it('starts inactive, then scrubs every secret added, longest first', () => {
    const redactor = createGrowingSecretRedactor();
    expect(redactor.active).toBe(false);
    expect(redactor.redact('tok tokenlong')).toBe('tok tokenlong');
    redactor.add(['tok']);
    redactor.add(['tokenlong', '']);
    expect(redactor.active).toBe(true);
    expect(redactor.redact('tok tokenlong')).toBe('[redacted] [redacted]');
  });
});
