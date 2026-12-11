import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../envLoader';

describe('loadEnv', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'restura-env-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('loads JSON env file', async () => {
    const file = join(dir, 'env.json');
    await writeFile(file, JSON.stringify({ API_BASE: 'https://api.example.com', TOKEN: 'abc' }));
    const env = await loadEnv(file);
    expect(env).toEqual({ API_BASE: 'https://api.example.com', TOKEN: 'abc' });
  });

  it('loads a JSON env file that starts with a UTF-8 BOM', async () => {
    const file = join(dir, 'env.json');
    await writeFile(file, `\uFEFF${JSON.stringify({ TOKEN: 'abc' })}`);
    expect(await loadEnv(file)).toEqual({ TOKEN: 'abc' });
  });

  it('stringifies number / boolean values in flat JSON and YAML env files', async () => {
    const json = join(dir, 'env.json');
    await writeFile(json, JSON.stringify({ PORT: 8080, DEBUG: true, NAME: 'x', OBJ: { a: 1 } }));
    expect(await loadEnv(json)).toMatchInlineSnapshot(`
      {
        "DEBUG": "true",
        "NAME": "x",
        "PORT": "8080",
      }
    `);
    const yaml = join(dir, 'env.yaml');
    await writeFile(yaml, 'PORT: 8080\nDEBUG: false\nRATIO: 0.5\n');
    expect(await loadEnv(yaml)).toMatchInlineSnapshot(`
      {
        "DEBUG": "false",
        "PORT": "8080",
        "RATIO": "0.5",
      }
    `);
  });

  it('loads YAML env file (.yaml)', async () => {
    const file = join(dir, 'env.yaml');
    await writeFile(file, 'API_BASE: https://api.example.com\nTOKEN: abc\n');
    const env = await loadEnv(file);
    expect(env).toEqual({ API_BASE: 'https://api.example.com', TOKEN: 'abc' });
  });

  it('loads YAML env file (.yml)', async () => {
    const file = join(dir, 'env.yml');
    await writeFile(file, 'FOO: bar\n');
    const env = await loadEnv(file);
    expect(env).toEqual({ FOO: 'bar' });
  });

  it('throws on non-object root (array)', async () => {
    const file = join(dir, 'env.json');
    await writeFile(file, JSON.stringify(['a', 'b']));
    await expect(loadEnv(file)).rejects.toThrow(/object of key/i);
  });

  it('throws on non-object root (string)', async () => {
    const file = join(dir, 'env.json');
    await writeFile(file, JSON.stringify('hello'));
    await expect(loadEnv(file)).rejects.toThrow(/object of key/i);
  });

  it('stringifies scalars and skips null / object values', async () => {
    const file = join(dir, 'env.json');
    await writeFile(
      file,
      JSON.stringify({ STRING_VAL: 'ok', NUM_VAL: 42, BOOL_VAL: true, NULL_VAL: null })
    );
    const env = await loadEnv(file);
    expect(env).toEqual({ STRING_VAL: 'ok', NUM_VAL: '42', BOOL_VAL: 'true' });
  });

  it('expands ${VAR} placeholders from process.env when option is set', async () => {
    process.env.TEST_RESTURA_TOKEN = 'secret-from-ci';
    try {
      const file = join(dir, 'env.json');
      await writeFile(file, JSON.stringify({ TOKEN: '${TEST_RESTURA_TOKEN}', PLAIN: 'literal' }));
      const env = await loadEnv(file, { expandEnvVars: true });
      expect(env).toEqual({ TOKEN: 'secret-from-ci', PLAIN: 'literal' });
    } finally {
      delete process.env.TEST_RESTURA_TOKEN;
    }
  });

  it('does NOT expand ${VAR} when option is unset (default behaviour)', async () => {
    process.env.TEST_RESTURA_TOKEN = 'secret-from-ci';
    try {
      const file = join(dir, 'env.json');
      await writeFile(file, JSON.stringify({ TOKEN: '${TEST_RESTURA_TOKEN}' }));
      const env = await loadEnv(file);
      expect(env).toEqual({ TOKEN: '${TEST_RESTURA_TOKEN}' });
    } finally {
      delete process.env.TEST_RESTURA_TOKEN;
    }
  });

  it('expands missing env vars to empty string, warning once per unset name on stderr', async () => {
    delete process.env.RESTURA_DEFINITELY_UNSET;
    const file = join(dir, 'env.json');
    await writeFile(
      file,
      JSON.stringify({
        X: 'before-${RESTURA_DEFINITELY_UNSET}-after',
        Y: '${RESTURA_DEFINITELY_UNSET}',
      })
    );
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const env = await loadEnv(file, { expandEnvVars: true });
      expect(env).toEqual({ X: 'before--after', Y: '' });
      expect(stderr.mock.calls.map((call) => String(call[0]))).toEqual([
        '[restura] WARNING: ${RESTURA_DEFINITELY_UNSET} is not set in the environment; ' +
          'it expanded to an empty string.\n',
      ]);
    } finally {
      stderr.mockRestore();
    }
  });
});
