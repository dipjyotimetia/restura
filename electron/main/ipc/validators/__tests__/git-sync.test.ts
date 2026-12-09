import { describe, expect, it } from 'vitest';
import { GitSetRemoteInputSchema, GitSyncInputSchema } from '../git';

describe('git sync validators', () => {
  it('accepts an optional note and merge message', () => {
    expect(GitSyncInputSchema.safeParse({ directoryPath: '/w' }).success).toBe(true);
    expect(
      GitSyncInputSchema.safeParse({ directoryPath: '/w', message: 'x', mergeMessage: 'y' }).success
    ).toBe(true);
    expect(
      GitSyncInputSchema.safeParse({ directoryPath: '/w', message: 'x'.repeat(2001) }).success
    ).toBe(false);
  });

  it('rejects option-shaped remote URLs and odd remote names at the boundary', () => {
    const parse = (url: string, name?: string) =>
      GitSetRemoteInputSchema.safeParse({ directoryPath: '/w', url, ...(name ? { name } : {}) })
        .success;
    expect(parse('https://example.com/r.git')).toBe(true);
    expect(parse('--upload-pack=evil')).toBe(false);
    expect(parse('  -oProxyCommand=evil')).toBe(false);
    expect(parse('https://example.com/r.git', '-origin')).toBe(false);
    expect(parse('https://example.com/r.git', 'up/stream')).toBe(false);
    expect(parse('https://example.com/r .git')).toBe(false);
    expect(parse('https://example.com/r.git\n--upload-pack=x')).toBe(false);
    expect(parse('https://example.com/\u0000r.git')).toBe(false);
    expect(parse('https://example.com/r.git\t')).toBe(true); // trimmed
  });
});
