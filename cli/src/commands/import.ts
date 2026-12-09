/**
 * `restura import <share-url|share-file> -o <file>` — open an end-to-end
 * encrypted share (ADR 0047 phase 3) and write the decrypted, redacted
 * OpenCollection YAML. `restura run <share-url>` reuses the same path through
 * `materializeShareCollection`.
 *
 * Downloads go through the shared remote-import core (HTTPS, public hosts,
 * every redirect re-validated, 10 MB cap) over the CLI's DNS-pinned guarded
 * fetch. Only the share id is requested; the key never leaves this process and
 * is never printed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchRemoteImport } from '@shared/import/remote-fetch';
import { downloadShareCollection, openShareResponse, parseShareUrl } from '@shared/share';
import type { Command } from 'commander';
import { createGuardedMcpFetch } from '../runner/mcpSession.js';

export interface ShareFetchDeps {
  /** Test seam; defaults to the CLI's SSRF-guarded, DNS-pinned fetch. */
  fetcher?: typeof fetch;
}

export interface ImportOpts {
  output: string;
  key?: string;
  force?: boolean;
}

/** Share files are tiny (≤ ~1.4 MB); refuse anything far larger before reading. */
const MAX_SHARE_FILE_BYTES = 2 * 1024 * 1024;

export function isShareUrl(value: string): boolean {
  return parseShareUrl(value) !== null;
}

async function withFetcher<T>(
  deps: ShareFetchDeps,
  run: (fetcher: typeof fetch) => Promise<T>
): Promise<T> {
  if (deps.fetcher) return run(deps.fetcher);
  const guarded = createGuardedMcpFetch({ allowLocalhost: false });
  try {
    return await run(guarded);
  } finally {
    await guarded.dispose();
  }
}

/** A share URL (downloaded) or a local `.restura-share.json` (needs `key`) → YAML. */
export async function readShareSource(
  source: string,
  opts: Pick<ImportOpts, 'key'>,
  deps: ShareFetchDeps = {}
): Promise<string> {
  const parts = parseShareUrl(source);
  if (parts) {
    return withFetcher(deps, (fetcher) =>
      downloadShareCollection(
        parts,
        async (url) => (await fetchRemoteImport(url, { fetcher })).text
      )
    );
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    throw new Error('Not a Restura share link (expected https://<host>/#/s/<id>?k=<key>).');
  }
  if (!opts.key) throw new Error('A share file needs its decryption key: pass --key <key>.');
  const text = readFileSync(source);
  if (text.length > MAX_SHARE_FILE_BYTES) throw new Error('Share file is too large.');
  return openShareResponse(text.toString('utf-8'), opts.key.trim());
}

export async function importShare(
  source: string,
  opts: ImportOpts,
  deps: ShareFetchDeps = {}
): Promise<void> {
  const yaml = await readShareSource(source, opts, deps);
  try {
    writeFileSync(opts.output, yaml, { flag: opts.force ? 'w' : 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`${opts.output} already exists; pass --force to overwrite it.`);
    }
    throw err;
  }
}

/** Decrypts a share URL to a temporary bundled OpenCollection file for `run`. */
export async function materializeShareCollection(
  url: string,
  deps: ShareFetchDeps = {}
): Promise<{ path: string; cleanup: () => void }> {
  const yaml = await readShareSource(url, {}, deps);
  const dir = mkdtempSync(path.join(tmpdir(), 'restura-share-'));
  const file = path.join(dir, 'collection.yaml');
  writeFileSync(file, yaml, { mode: 0o600 });
  return { path: file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function registerImportCommand(program: Command): void {
  program
    .command('import')
    .description(
      'Open an encrypted Restura share link (or share file + --key) and write the collection as OpenCollection YAML'
    )
    .argument(
      '<source>',
      'Share link (https://<host>/#/s/<id>?k=<key>) or a .restura-share.json file'
    )
    .requiredOption('-o, --output <file>', 'Where to write the decrypted OpenCollection YAML')
    .option('--key <key>', 'Decryption key for a share file (share links carry their own key)')
    .option('--force', 'Overwrite the output file if it exists')
    .action(async (source: string, opts: ImportOpts) => {
      try {
        await importShare(source, opts);
        process.stdout.write(`✓ Decrypted shared collection → ${opts.output}\n`);
      } catch (err) {
        // Error messages never contain the key (parse failures do not echo input).
        console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
        process.exit(2);
      }
    });
}
