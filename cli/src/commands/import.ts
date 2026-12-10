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
import { validateURL } from '@shared/protocol/url-validation';
import {
  downloadShareCollection,
  openShareResponse,
  parseShareUrl,
  type ShareLinkParts,
} from '@shared/share';
import type { Command } from 'commander';
import { createGuardedMcpFetch } from '../runner/mcpSession.js';

export interface ShareFetchDeps {
  /** Test seam; defaults to the CLI's SSRF-guarded, DNS-pinned fetch. */
  fetcher?: typeof fetch;
}

/** Network policy for the share download (same flags as `restura run`). */
export interface ShareNetOpts {
  /** `--allow-localhost`: a self-host share on loopback (http allowed there). */
  allowLocalhost?: boolean;
  /** `--allow-private-ips`: a self-host share on RFC 1918 / CGNAT / link-local. */
  allowPrivateIps?: boolean;
}

export interface ImportOpts extends ShareNetOpts {
  output: string;
  key?: string;
  force?: boolean;
}

type Env = Record<string, string | undefined>;

/** Share files are tiny (≤ ~1.4 MB); refuse anything far larger before reading. */
const MAX_SHARE_FILE_BYTES = 2 * 1024 * 1024;
/** Env var holding a share key, so it stays out of shell history and CI logs. */
export const SHARE_KEY_ENV = 'RESTURA_SHARE_KEY';

/**
 * A share link from the command line. The path form is accepted here (typed
 * input), and a keyless hash link takes its key from RESTURA_SHARE_KEY.
 */
function parseShareArg(source: string, env: Env): ShareLinkParts | null {
  const direct = parseShareUrl(source, { allowPathForm: true });
  if (direct) return direct;
  const key = env[SHARE_KEY_ENV]?.trim();
  if (!key || !source.includes('#/s/') || /[?&]k=/.test(source)) return null;
  return parseShareUrl(`${source}${source.includes('?') ? '&' : '?'}k=${key}`);
}

export function isShareUrl(value: string, env: Env = process.env): boolean {
  return parseShareArg(value, env) !== null;
}

async function withFetcher<T>(
  deps: ShareFetchDeps,
  net: ShareNetOpts,
  run: (fetcher: typeof fetch) => Promise<T>
): Promise<T> {
  if (deps.fetcher) return run(deps.fetcher);
  const guarded = createGuardedMcpFetch({
    allowLocalhost: net.allowLocalhost === true,
    allowPrivateIps: net.allowPrivateIps === true,
  });
  try {
    return await run(guarded);
  } finally {
    await guarded.dispose();
  }
}

/**
 * Default: the shared remote-import core (public HTTPS only, redirects
 * re-validated). With --allow-localhost / --allow-private-ips the same policy
 * is checked here with those exceptions and the request goes straight through
 * the guarded fetch (which re-checks at dial time); redirects are refused.
 */
async function fetchShareText(url: string, fetcher: typeof fetch, net: ShareNetOpts) {
  if (!net.allowLocalhost && !net.allowPrivateIps) {
    return (await fetchRemoteImport(url, { fetcher })).text;
  }
  const policy = validateURL(url, {
    allowedSchemes: net.allowLocalhost ? ['https:', 'http:'] : ['https:'],
    allowLocalhost: net.allowLocalhost === true,
    allowPrivateIPs: net.allowPrivateIps === true,
  });
  if (!policy.valid) throw new Error(policy.error ?? 'The share URL is not allowed.');
  const response = await fetcher(url, {
    redirect: 'manual',
    headers: { Accept: 'application/json' },
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error('The share server redirected; redirects are not followed.');
  }
  if (!response.ok) throw new Error(`Remote import failed with HTTP ${response.status}.`);
  const text = await response.text();
  if (text.length > MAX_SHARE_FILE_BYTES) throw new Error('Share response is too large.');
  return text;
}

/** A share URL (downloaded) or a local `.restura-share.json` (needs a key) → YAML. */
export async function readShareSource(
  source: string,
  opts: Pick<ImportOpts, 'key' | 'allowLocalhost' | 'allowPrivateIps'>,
  deps: ShareFetchDeps = {},
  env: Env = process.env
): Promise<string> {
  const parts = parseShareArg(source, env);
  if (parts) {
    return withFetcher(deps, opts, (fetcher) =>
      downloadShareCollection(parts, (url) => fetchShareText(url, fetcher, opts))
    );
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    throw new Error('Not a Restura share link (expected https://<host>/#/s/<id>?k=<key>).');
  }
  const key = (opts.key ?? env[SHARE_KEY_ENV])?.trim();
  if (!key) {
    throw new Error(`A share file needs its decryption key: pass --key or set ${SHARE_KEY_ENV}.`);
  }
  const text = readFileSync(source);
  if (text.length > MAX_SHARE_FILE_BYTES) throw new Error('Share file is too large.');
  return openShareResponse(text.toString('utf-8'), key);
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

/** A share link decrypted for `run`: the file, the private temp dir holding it, and its removal. */
export interface MaterializedShareCollection {
  path: string;
  tempDir: string;
  cleanup: () => void;
}

/** Decrypts a share URL to a temporary bundled OpenCollection file for `run`. */
export async function materializeShareCollection(
  url: string,
  deps: ShareFetchDeps = {},
  net: ShareNetOpts = {},
  env: Env = process.env
): Promise<MaterializedShareCollection> {
  const yaml = await readShareSource(url, net, deps, env);
  const dir = mkdtempSync(path.join(tmpdir(), 'restura-share-'));
  const file = path.join(dir, 'collection.yaml');
  writeFileSync(file, yaml, { mode: 0o600 });
  return {
    path: file,
    tempDir: dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * `restura run <arg>`: a share link becomes a private temp file (with the temp
 * dir to remove on exit); anything else is a path, with nothing to clean.
 */
export async function resolveRunCollection(
  arg: string,
  net: ShareNetOpts = {},
  deps: ShareFetchDeps = {},
  env: Env = process.env
): Promise<{ path: string } | MaterializedShareCollection> {
  if (!isShareUrl(arg, env)) return { path: arg };
  return materializeShareCollection(arg, deps, net, env);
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
    .option(
      '--key <key>',
      `Decryption key for a share file (or set ${SHARE_KEY_ENV}; prefer the env var in CI)`
    )
    .option('--force', 'Overwrite the output file if it exists')
    .option('--allow-localhost', 'Allow a share server on localhost (self-host)')
    .option('--allow-private-ips', 'Allow a share server on a private network address')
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
