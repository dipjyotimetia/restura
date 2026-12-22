import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { nextVersion, runCli } from '../../scripts/release-version.mjs';

describe('nextVersion', () => {
  it.each([
    ['1.12.1', 'patch', '1.12.2'],
    ['1.12.1', 'minor', '1.13.0'],
    ['1.12.1', 'major', '2.0.0'],
  ])('bumps %s by %s to %s', (current, bump, expected) => {
    expect(nextVersion(current, bump)).toBe(expected);
  });

  it('appends a prerelease identifier to the next stable version', () => {
    expect(nextVersion('1.12.1', 'patch', 'beta.1')).toBe('1.12.2-beta.1');
  });

  it('rejects non-stable current versions, unknown bumps, and bad identifiers', () => {
    expect(() => nextVersion('1.12.1-beta.1', 'patch')).toThrow(/stable/);
    expect(() => nextVersion('1.12', 'patch')).toThrow(/stable/);
    expect(() => nextVersion('1.12.1', 'prepatch')).toThrow(/bump/);
    expect(() => nextVersion('1.12.1', 'patch', 'beta 1')).toThrow(/identifier/);
  });
});

describe('runCli', () => {
  function io(files: Record<string, string>) {
    const lines: string[] = [];
    return {
      files,
      lines,
      read: (file: string) => files[file] ?? '',
      write: (file: string, text: string) => {
        files[file] = text;
      },
      log: (line: string) => {
        lines.push(line);
      },
    };
  }

  it('prints the next version from package.json', () => {
    const fake = io({ 'package.json': '{"version":"1.12.1"}' });
    runCli(['next', 'minor', 'beta.2'], fake);
    expect(fake.lines).toEqual(['1.13.0-beta.2']);
  });

  it('prints the current version only when root and CLI agree', () => {
    const fake = io({
      'package.json': '{"version":"1.12.1"}',
      'cli/package.json': '{"version":"1.12.1"}',
    });
    runCli(['current'], fake);
    expect(fake.lines).toEqual(['1.12.1']);
    fake.files['cli/package.json'] = '{"version":"1.12.0"}';
    expect(() => runCli(['current'], fake)).toThrow(/does not match/);
  });

  it('sets only the released version fields and leaves everything else byte-identical', () => {
    // The real manifests: a rewrite that reformats them would put noise in
    // the version-bump commit.
    const paths = [
      'package.json',
      'package-lock.json',
      'cli/package.json',
      'extension/vscode/package.json',
    ];
    const before = Object.fromEntries(paths.map((path) => [path, readFileSync(path, 'utf8')]));
    const fake = io({ ...before });
    runCli(['set', '99.0.0-beta.1'], fake);

    expect(Object.keys(fake.files).sort()).toEqual([...paths].sort());
    const changed = paths.map((path) => {
      const old = before[path]?.split('\n') ?? [];
      const lines = fake.files[path]?.split('\n') ?? [];
      expect(lines.length, path).toBe(old.length);
      return lines.filter((line, i) => line !== old[i]).map((line) => line.trim());
    });
    const field = '"version": "99.0.0-beta.1",';
    // The lockfile holds the root version twice, plus the two workspaces.
    expect(changed).toEqual([[field], [field, field, field, field], [field], [field]]);
  });

  it('rejects unknown commands and invalid versions', () => {
    expect(() => runCli(['bogus'], io({}))).toThrow(/Usage/);
    expect(() => runCli(['set', '1.2'], io({}))).toThrow(/semver/);
    expect(() => runCli(['set'], io({}))).toThrow(/semver/);
  });
});
