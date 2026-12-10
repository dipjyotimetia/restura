import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createShareBundle, formatShareUrl } from '@shared/share';
import type { Collection } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  importShare,
  isShareUrl,
  materializeShareCollection,
  readShareSource,
  resolveRunCollection,
} from '../import';

const collection = {
  id: 'c1',
  name: 'CLI Shared',
  items: [],
  variables: [{ id: 'v', key: 'token', value: 'hunter2', enabled: true, secret: true }],
} as unknown as Collection;
const id = 'AbCdEfGhIjKlMnOpQrStUvWx';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'restura-cli-share-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function served() {
  const bundle = await createShareBundle(collection);
  const fetcher = vi.fn(async (url: string) => {
    expect(url).toBe(`https://share.example.com/api/share/${id}`);
    return new Response(JSON.stringify(bundle.envelope), {
      headers: { 'content-type': 'application/json' },
    });
  });
  const url = formatShareUrl({ origin: 'https://share.example.com', id, key: bundle.keyFragment });
  return { bundle, fetcher, url };
}

describe('restura import <share-url>', () => {
  it('recognises share URLs only', () => {
    expect(isShareUrl(`https://h.example.com/#/s/${id}?k=${'K'.repeat(43)}`)).toBe(true);
    expect(isShareUrl('./collection')).toBe(false);
    expect(isShareUrl('https://example.com/collection.json')).toBe(false);
  });

  it('downloads, decrypts and writes redacted OpenCollection YAML; never sends the key', async () => {
    const { bundle, fetcher, url } = await served();
    const out = path.join(dir, 'shared.yaml');
    await importShare(url, { output: out }, { fetcher: fetcher as unknown as typeof fetch });
    const yaml = readFileSync(out, 'utf-8');
    expect(yaml).toContain('CLI Shared');
    expect(yaml).not.toContain('hunter2');
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain(bundle.keyFragment);
  });

  it('refuses to overwrite an existing file without --force', async () => {
    const { fetcher, url } = await served();
    const out = path.join(dir, 'exists.yaml');
    writeFileSync(out, 'keep');
    await expect(
      importShare(url, { output: out }, { fetcher: fetcher as unknown as typeof fetch })
    ).rejects.toThrow(/already exists/);
    expect(readFileSync(out, 'utf-8')).toBe('keep');
  });

  it('opens an encrypted share file with --key', async () => {
    const { bundle } = await served();
    const file = path.join(dir, 'c.restura-share.json');
    writeFileSync(file, JSON.stringify(bundle.envelope));
    expect(await readShareSource(file, { key: bundle.keyFragment })).toContain('CLI Shared');
    await expect(readShareSource(file, {})).rejects.toThrow(/--key/);
  });

  it('refuses a tampered share', async () => {
    const { bundle, url } = await served();
    const tampered = { ...bundle.envelope, ct: `${bundle.envelope.ct.slice(0, -2)}AA` };
    const fetcher = async () => new Response(JSON.stringify(tampered));
    await expect(
      readShareSource(url, {}, { fetcher: fetcher as unknown as typeof fetch })
    ).rejects.toThrow(/decrypt/i);
  });

  it('refuses a share URL on a private or http host before fetching', async () => {
    const fetcher = vi.fn();
    const key = 'K'.repeat(43);
    await expect(
      readShareSource(
        `https://10.0.0.5/#/s/${id}?k=${key}`,
        {},
        {
          fetcher: fetcher as unknown as typeof fetch,
        }
      )
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('materializes a share URL to a temporary bundled collection for `run`', async () => {
    const { fetcher, url } = await served();
    const tmp = await materializeShareCollection(url, {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(tmp.path.endsWith('.yaml')).toBe(true);
    expect(readFileSync(tmp.path, 'utf-8')).toContain('CLI Shared');
    tmp.cleanup();
    expect(existsSync(tmp.path)).toBe(false);
  });

  it('resolves `run <share-url>` to a temporary file and leaves paths alone', async () => {
    const { fetcher, url } = await served();
    const deps = { fetcher: fetcher as unknown as typeof fetch };
    const plain = await resolveRunCollection('./my-collection', {}, deps);
    expect(plain).toEqual({ path: './my-collection' });
    expect(fetcher).not.toHaveBeenCalled();
    const shared = await resolveRunCollection(url, {}, deps);
    expect(shared.path).not.toBe(url);
    expect('tempDir' in shared && shared.path.startsWith(shared.tempDir)).toBe(true);
    expect(readFileSync(shared.path, 'utf-8')).toContain('CLI Shared');
    if ('cleanup' in shared) shared.cleanup();
    expect(existsSync(shared.path)).toBe(false);
  });

  it('reaches a loopback self-host share only with --allow-localhost', async () => {
    const { bundle } = await served();
    const url = formatShareUrl({ origin: 'http://localhost:3000', id, key: bundle.keyFragment });
    const fetcher = vi.fn(async () => new Response(JSON.stringify(bundle.envelope)));
    const deps = { fetcher: fetcher as unknown as typeof fetch };
    await expect(readShareSource(url, {}, deps)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readShareSource(url, { allowLocalhost: true }, deps)).toContain('CLI Shared');
    expect(fetcher.mock.calls[0]?.[0]).toBe(`http://localhost:3000/api/share/${id}`);
  });

  it('reaches a private-network share only with --allow-private-ips', async () => {
    const { bundle } = await served();
    const url = formatShareUrl({ origin: 'https://10.1.2.3', id, key: bundle.keyFragment });
    const fetcher = vi.fn(async () => new Response(JSON.stringify(bundle.envelope)));
    const deps = { fetcher: fetcher as unknown as typeof fetch };
    await expect(readShareSource(url, {}, deps)).rejects.toThrow();
    expect(await readShareSource(url, { allowPrivateIps: true }, deps)).toContain('CLI Shared');
  });

  it('takes the key from RESTURA_SHARE_KEY so it stays out of shell history', async () => {
    const { bundle, fetcher } = await served();
    const keyless = `https://share.example.com/#/s/${id}`;
    const env = { RESTURA_SHARE_KEY: bundle.keyFragment };
    const deps = { fetcher: fetcher as unknown as typeof fetch };
    expect(isShareUrl(keyless, env)).toBe(true);
    expect(await readShareSource(keyless, {}, deps, env)).toContain('CLI Shared');
    const file = path.join(dir, 'env.restura-share.json');
    writeFileSync(file, JSON.stringify(bundle.envelope));
    expect(await readShareSource(file, {}, {}, env)).toContain('CLI Shared');
  });

  it('keeps 410 typed as expired', async () => {
    const url = formatShareUrl({ origin: 'https://share.example.com', id, key: 'K'.repeat(43) });
    const fetcher = async () => new Response('{"error":"gone","code":"expired"}', { status: 410 });
    await expect(
      readShareSource(url, {}, { fetcher: fetcher as unknown as typeof fetch })
    ).rejects.toMatchObject({ code: 'expired' });
  });
});
