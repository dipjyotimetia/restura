import { describe, expect, it } from 'vitest';
import { importPostmanEnvironmentDetailed } from '@/features/collections/lib/importers/postman-environment';
import type { Environment, ScopedVariable } from '@/types';
import {
  countVariableExportSecrets,
  environmentExportRows,
  exportPostmanEnvironment,
  exportPostmanGlobals,
  postmanVariableFileName,
} from '../postmanEnvironmentExport';

const now = new Date('2026-12-11T00:00:00.000Z');

function v(key: string, value: string, extra: Partial<ScopedVariable> = {}): ScopedVariable {
  return { id: key, key, value, enabled: true, ...extra };
}

function env(variables: ScopedVariable[], extra: Partial<Environment> = {}): Environment {
  return { id: 'e1', name: 'Staging', variables, ...extra } as Environment;
}

describe('exportPostmanEnvironment', () => {
  it('writes the Postman environment shape', () => {
    const { file } = exportPostmanEnvironment(env([v('baseUrl', 'https://api.test')]), [], {
      includeSecrets: false,
      now,
    });
    expect(file).toMatchObject({
      name: 'Staging',
      _postman_variable_scope: 'environment',
      _postman_exported_at: now.toISOString(),
      values: [{ key: 'baseUrl', value: 'https://api.test', type: 'default', enabled: true }],
    });
    expect(typeof file.id).toBe('string');
  });

  it('blanks secrets by default and keeps them only when included', () => {
    const e = env([
      v('baseUrl', 'https://api.test'),
      v('apiToken', 'tok-123'),
      v('password', 'hunter2', { secret: true }),
    ]);
    const redacted = exportPostmanEnvironment(e, [], { includeSecrets: false, now }).file.values;
    expect(redacted.map((r) => r.value)).toEqual(['https://api.test', '', '']);
    expect(redacted[2]?.type).toBe('secret');

    const included = exportPostmanEnvironment(e, [], { includeSecrets: true, now }).file.values;
    expect(included.map((r) => r.value)).toEqual(['https://api.test', 'tok-123', 'hunter2']);
  });

  it('redacts credentials inside ordinary values by default', () => {
    const e = env([v('dbUrl', 'postgres://admin:s3cret@db.test/app')]);
    const [row] = exportPostmanEnvironment(e, [], { includeSecrets: false, now }).file.values;
    expect(row?.value).not.toContain('s3cret');
  });

  it('exports keychain-backed variables empty even when secrets are included', () => {
    const e = env([v('apiKey', '', { secretRef: 'ref-1' } as Partial<ScopedVariable>)]);
    const result = exportPostmanEnvironment(e, [], { includeSecrets: true, now });
    expect(result.file.values).toEqual([
      { key: 'apiKey', value: '', type: 'secret', enabled: true },
    ]);
    expect(result.emptyHandleKeys).toEqual(['apiKey']);
  });

  it('leaves private variables out of the file and names them', () => {
    const e = env([v('shared', 'a'), v('mine', 'b', { private: true })]);
    const result = exportPostmanEnvironment(e, [], { includeSecrets: true, now });
    expect(result.file.values.map((r) => r.key)).toEqual(['shared']);
    expect(result.privateKeys).toEqual(['mine']);
  });

  it('merges a sub-environment over its base, the way it resolves', () => {
    const base = env([v('baseUrl', 'https://base.test'), v('region', 'us'), v('timeout', '30')], {
      id: 'base',
      name: 'Base',
      collectionId: 'c1',
    } as Partial<Environment>);
    const child = env([v('region', 'eu'), v('timeout', '5', { enabled: false }), v('extra', 'x')], {
      id: 'child',
      name: 'EU',
      parentId: 'base',
      collectionId: 'c1',
    } as Partial<Environment>);
    const rows = environmentExportRows(child, [base, child]);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.value]))).toEqual({
      baseUrl: 'https://base.test',
      region: 'eu',
      timeout: '30',
      extra: 'x',
    });
  });

  it('ignores a parent from another collection', () => {
    const base = env([v('baseUrl', 'https://base.test')], {
      id: 'base',
      collectionId: 'other',
    } as Partial<Environment>);
    const child = env([v('region', 'eu')], {
      id: 'child',
      parentId: 'base',
      collectionId: 'c1',
    } as Partial<Environment>);
    expect(environmentExportRows(child, [base, child]).map((r) => r.key)).toEqual(['region']);
  });

  it('round-trips through the Postman environment importer', () => {
    const e = env([
      v('baseUrl', 'https://api.test'),
      v('flag', 'on', { enabled: false }),
      v('password', 'hunter2', { secret: true }),
    ]);
    const { file } = exportPostmanEnvironment(e, [], { includeSecrets: true, now });
    const imported = importPostmanEnvironmentDetailed(JSON.parse(JSON.stringify(file)), {
      keepSecretValues: true,
    }).environment;
    expect(imported.name).toBe('Staging');
    expect(
      imported.variables.map(({ key, value, enabled, secret }) => ({ key, value, enabled, secret }))
    ).toEqual([
      { key: 'baseUrl', value: 'https://api.test', enabled: true, secret: undefined },
      { key: 'flag', value: 'on', enabled: false, secret: undefined },
      { key: 'password', value: 'hunter2', enabled: true, secret: true },
    ]);
  });
});

describe('countVariableExportSecrets', () => {
  it('counts only plaintext values the redacted file would blank', () => {
    expect(
      countVariableExportSecrets([
        v('baseUrl', 'https://api.test'),
        v('apiToken', 'tok'),
        v('password', 'x', { secret: true }),
        v('emptySecret', '', { secret: true }),
        v('handle', '', { secretRef: 'r' } as Partial<ScopedVariable>),
        v('privateToken', 'p', { private: true }),
      ])
    ).toBe(2);
  });
});

describe('exportPostmanGlobals', () => {
  it('writes a globals-scoped file', () => {
    const { file } = exportPostmanGlobals(
      { host: 'api.test', token: 'abc' },
      { includeSecrets: false, now }
    );
    expect(file.name).toBe('Globals');
    expect(file._postman_variable_scope).toBe('globals');
    expect(file.values).toEqual([
      { key: 'host', value: 'api.test', type: 'default', enabled: true },
      { key: 'token', value: '', type: 'default', enabled: true },
    ]);
  });
});

describe('postmanVariableFileName', () => {
  it('names the file by scope and strips unsafe characters', () => {
    expect(postmanVariableFileName('Staging', 'environment')).toBe(
      'Staging.postman_environment.json'
    );
    expect(postmanVariableFileName('a/b:c', 'globals')).toBe('a_b_c.postman_globals.json');
    expect(postmanVariableFileName('  ', 'environment')).toBe(
      'environment.postman_environment.json'
    );
  });
});
