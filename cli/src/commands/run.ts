import { existsSync, readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import type { Command } from 'commander';
import { CompositeReporter } from '../reporters/composite.js';
import { HtmlReporter } from '../reporters/html.js';
import { JsonReporter } from '../reporters/json.js';
import { JUnitReporter } from '../reporters/junit.js';
import { LiveReporter } from '../reporters/live.js';
import { StatsReporter } from '../reporters/stats.js';
import { TuiReporter } from '../reporters/tui.js';
import type { Reporter, RunResult } from '../reporters/types.js';
import { loadIterationData } from '../runner/dataLoader.js';
import { loadEnv } from '../runner/envLoader.js';
import type { SchemaDriftMode } from '../runner/executors/grpc-drift.js';
import { loadExternalSecretResolver } from '../runner/external-secret-config.js';
import { parseRetryOn } from '../runner/retry.js';
import { type RunOptions, runCollection } from '../runner/runner.js';
import {
  isS3CollectionUrl,
  materializeS3Collection,
  registerTempDirCleanup,
} from '../runner/s3CollectionSource.js';
import { interactive, showCursor } from '../ui/colors.js';
import { runWizard } from '../ui/wizard.js';
import { resolveRunCollection } from './import.js';

export interface RunOpts {
  s3Endpoint?: string;
  s3Region?: string;
  s3PathStyle?: boolean;
  s3RequireEncryption?: boolean;
  env?: string;
  globals?: string;
  envVar?: string[];
  iterationCount?: string;
  delayRequest?: string;
  reporter?: string;
  output?: string;
  reporterOutput?: string[];
  bail: boolean;
  timeout: string;
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
  folder?: string;
  include?: string[];
  exclude?: string[];
  data?: string;
  maxIterations?: string;
  retry: string;
  retryOn: string;
  sseDuration?: string;
  sseEvents?: string;
  wsDuration?: string;
  wsMessages?: string;
  insecure?: boolean;
  ca?: string;
  clientCert?: string;
  clientKey?: string;
  certPassphrase?: string;
  proxy?: string;
  externalSecretsConfig?: string;
  strictImport?: boolean;
  /** Exit 1 when any item was skipped (a preset, placeholder or unknown kind the CLI cannot run). */
  failOnSkip?: boolean;
  /** `--fail-on-schema-drift [level]`: true when passed without a level (= breaking). */
  failOnSchemaDrift?: boolean | string;
  /** commander's negated flag: false when `--no-contract` is passed. */
  contract?: boolean;
  /** commander's negated flag: false when `--no-collection-tls-overrides` is passed. */
  collectionTlsOverrides?: boolean;
}

/** Build TLS options from --insecure / --ca / --client-cert / --client-key. */
function buildTls(opts: RunOpts): RunOptions['tls'] | undefined {
  const tls: NonNullable<RunOptions['tls']> = {};
  if (opts.insecure) tls.rejectUnauthorized = false;
  if (opts.ca) tls.ca = readFileSync(opts.ca, 'utf-8');
  if (opts.clientCert) tls.cert = readFileSync(opts.clientCert, 'utf-8');
  if (opts.clientKey) tls.key = readFileSync(opts.clientKey, 'utf-8');
  if (opts.certPassphrase) tls.passphrase = opts.certPassphrase;
  return Object.keys(tls).length > 0 ? tls : undefined;
}

/**
 * Wires the `restura run [collection]` subcommand into the root program.
 *
 * `[collection]` accepts either a directory (OpenCollection or legacy layout)
 * or a single bundled OpenCollection `.yaml`/`.yml` file. When omitted in an
 * interactive terminal the wizard prompts for it; in a non-TTY (CI) a missing
 * collection is exit 2 — the wizard never blocks on stdin.
 *
 * Exit codes:
 *   0 — every request passed AND at least one request was run
 *   1 — one or more requests failed or errored (or the collection was empty, or the
 *       run was interrupted by SIGINT / SIGTERM, or `--fail-on-skip` and an item was skipped)
 *   2 — internal error (missing collection in CI, bad reporter name, IO failure, …)
 */
export function registerRunCommand(program: Command): void {
  program
    .command('run')
    .description(
      'Run a Restura collection (omit <collection> in a terminal for an interactive wizard)'
    )
    .argument(
      '[collection]',
      'Path to a collection: OpenCollection directory or bundled YAML, legacy `_collection.yaml` directory, a Postman collection (v2.x .json; v3 folder, .zip or .json/.yaml), or an encrypted Restura share link (https://<host>/#/s/<id>?k=<key>). Omit in a TTY to pick one interactively.'
    )
    .option(
      '-e, --env <file>',
      'Path to env file: flat key/value json or yaml, or a Postman environment export'
    )
    .option(
      '-g, --globals <file>',
      'Postman globals export (or flat key/value file); lowest-precedence variables'
    )
    .option(
      '--env-var <kv...>',
      'Set variables: --env-var token=abc base=https://x (wins over --env)'
    )
    .option(
      '--reporter <list>',
      'Reporter(s), comma-separated: tui | live | json | junit | html | stats (default: tui in a terminal, live otherwise)'
    )
    .option('--output <file>', 'Output path when only one file reporter is used')
    .option(
      '--reporter-output <kv...>',
      'Per-reporter output paths: --reporter-output junit=junit.xml html=report.html'
    )
    .option('--bail', 'Stop on first failure', false)
    .option('--timeout <ms>', 'Per-request timeout', '30000')
    .option('--allow-localhost', 'Permit localhost / 127.0.0.1 targets (off by default)', false)
    .option(
      '--allow-private-ips',
      'Permit private-network targets (RFC1918, CGNAT, link-local; e.g. docker-compose service hosts). Loopback still needs --allow-localhost; cloud metadata is always blocked',
      false
    )
    .option(
      '--s3-endpoint <url>',
      's3:// collections: S3-compatible endpoint (R2, MinIO, B2, Wasabi)'
    )
    .option(
      '--s3-region <region>',
      's3:// collections: bucket region (default AWS_REGION or us-east-1)'
    )
    .option('--s3-path-style', 's3:// collections: path-style addressing (MinIO, dotted buckets)')
    .option(
      '--s3-require-encryption',
      's3:// collections: refuse a bucket collection that is not encrypted'
    )
    .option('--folder <path>', 'Only run requests under this folder path')
    .option('--include <pattern...>', 'Include requests matching pattern (repeatable)')
    .option('--exclude <pattern...>', 'Exclude requests matching pattern (repeatable)')
    .option('--data <file>', 'CSV or JSON file driving iterations (one row per iteration)')
    .option(
      '-n, --iteration-count <n>',
      'Number of iterations (with --data, rows are reused: the last row repeats past the end)'
    )
    .option('--delay-request <ms>', 'Pause between requests')
    .option(
      '--max-iterations <n>',
      'Cap the number of iterations (safety against large data files)'
    )
    .option(
      '--retry <n>',
      'Number of retry attempts on failure (POST/PATCH are only retried when the connection failed before sending)',
      '0'
    )
    .option(
      '--retry-on <list>',
      'Comma-separated retry triggers: network,5xx,4xx,<status>',
      'network,5xx'
    )
    .option('--sse-duration <ms>', 'How long to keep SSE streams open', '5000')
    .option('--sse-events <n>', 'Stop SSE after N events received')
    .option('--ws-duration <ms>', 'How long to keep WebSocket connections open', '5000')
    .option('--ws-messages <n>', 'Stop a WebSocket after N messages received')
    .option('--insecure', 'Skip TLS certificate verification (self-signed / staging)')
    .option(
      '--no-contract',
      'Do not validate responses against the OpenAPI spec the collection attaches (on by default)'
    )
    .option(
      '--no-collection-tls-overrides',
      "Ignore a collection's verifySsl:false, caCert, cipherSuites and minTlsVersion overrides"
    )
    .option('--ca <file>', 'PEM CA bundle to trust (private CA)')
    .option('--client-cert <file>', 'PEM client certificate for mutual TLS')
    .option('--client-key <file>', 'PEM client private key for mutual TLS')
    .option('--cert-passphrase <value>', 'Passphrase for an encrypted client key')
    .option('--proxy <url>', 'HTTP(S) proxy URL (overrides HTTP_PROXY; composes with TLS options)')
    .option(
      '--external-secrets-config <file>',
      'YAML/JSON file mapping external secret profile ids to explicit identities'
    )
    .option(
      '--strict-import',
      'Postman input: exit 2 without running anything if the import report has any entry',
      false
    )
    .option(
      '--fail-on-skip',
      'Exit 1 if any item was skipped (Kafka / MQTT / Socket.IO presets, placeholders, unknown kinds)',
      false
    )
    .option(
      '--fail-on-schema-drift [level]',
      "gRPC: reflect each request's service and fail it when the schema drifted from the saved snapshot. level: breaking (default) | any"
    )
    .action(async (pathArg: string | undefined, opts: RunOpts) => {
      // `--fail-on-schema-drift ./coll`: commander hands the path to the
      // optional [level]; give it back.
      let { collectionPath, failOnSchemaDrift } = splitSchemaDriftLevel(
        pathArg,
        opts.failOnSchemaDrift
      );
      opts.failOnSchemaDrift = failOnSchemaDrift;
      collectionPath ??= recoverSwallowedCollection(opts);
      // A missing collection launches the wizard in a TTY; in CI it's an error
      // (never block on stdin) matching commander's required-argument behaviour.
      if (!collectionPath) {
        if (!interactive) {
          console.error(
            "✗ missing required argument 'collection'. Pass a path (e.g. `restura run ./my-collection`) " +
              'or run in an interactive terminal to pick one.' +
              (opts.include || opts.exclude
                ? ' --include / --exclude take every value after them: put the collection first, or end their values with `--`.'
                : '')
          );
          process.exit(2);
        }
        const wiz = await runWizard();
        await executeRun(wiz.collectionPath, { ...opts, ...wiz.opts });
        return;
      }
      // Encrypted share link (ADR 0047): decrypt to a private temp file, run
      // it, and remove it however the process exits. The key is never printed.
      let resolved: Awaited<ReturnType<typeof resolveRunCollection>>;
      try {
        resolved = await resolveRunCollection(collectionPath, {
          allowLocalhost: Boolean(opts.allowLocalhost),
          allowPrivateIps: Boolean(opts.allowPrivateIps),
        });
      } catch (err) {
        console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
        process.exit(2);
      }
      registerRunCollectionCleanup(resolved);
      return executeRun(resolved.path, opts);
    });
}

/**
 * A share-link run decrypts into a private temp directory: remove it on exit
 * and on Ctrl-C / SIGTERM (as `s3://` runs do), without pre-empting run's
 * cooperative first-signal cancel. A plain path has nothing to clean.
 */
export function registerRunCollectionCleanup(
  resolved: { path: string; tempDir?: string },
  proc?: Parameters<typeof registerTempDirCleanup>[1]
): void {
  if (!resolved.tempDir) return;
  registerTempDirCleanup(resolved.tempDir, proc);
}

/**
 * Execute a fully-resolved run: load env + iteration data, build the reporter
 * chain, run the collection, and exit with the documented code. Extracted from
 * the command action so the interactive wizard and a direct `run <collection>`
 * invocation share one code path. Always exits the process.
 */
export async function executeRun(collectionPath: string, opts: RunOpts): Promise<never> {
  try {
    // s3://bucket/prefix/<collectionId>: read-only pull into a temp directory.
    if (isS3CollectionUrl(collectionPath)) {
      const pulled = await materializeS3Collection(collectionPath, {
        ...(opts.s3Endpoint ? { endpoint: opts.s3Endpoint } : {}),
        ...(opts.s3Region ? { region: opts.s3Region } : {}),
        pathStyle: Boolean(opts.s3PathStyle),
        requireEncryption: Boolean(opts.s3RequireEncryption),
        allowLocalhost: Boolean(opts.allowLocalhost),
        allowPrivateIps: Boolean(opts.allowPrivateIps),
      });
      registerTempDirCleanup(pulled.directory);
      collectionPath = pulled.directory;
    }
    // Globals < env file; --env-var also wins over collection variables.
    // `pm.environment` sees the --env file only, never the --globals values.
    const environmentVars = opts.env ? await loadEnv(opts.env, { expandEnvVars: true }) : {};
    const globalsVars = opts.globals
      ? await loadEnv(opts.globals, { expandEnvVars: true })
      : undefined;
    const envVars = { ...globalsVars, ...environmentVars };
    const overrideVars = parseEnvVarFlags(opts.envVar);
    const iterations = withIterationCount(
      await loadIterationData(opts.data),
      opts.iterationCount === undefined
        ? undefined
        : numericFlag('--iteration-count', opts.iterationCount, { min: 1, integer: true })
    );
    const failOnSchemaDrift = schemaDriftMode(opts.failOnSchemaDrift);
    const reporter = buildReporters(opts);
    const tls = buildTls(opts);
    const externalSecretResolver = await loadExternalSecretResolver(opts.externalSecretsConfig);

    // First Ctrl-C / SIGTERM cancels cooperatively so reporters still write
    // their (partial) output and the live dashboard restores the terminal; a
    // second one force-exits.
    const interrupt = new AbortController();
    const onSignal = (): void => {
      if (interrupt.signal.aborted) {
        showCursor();
        process.exit(130);
      }
      interrupt.abort();
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    const result = await runCollection(
      collectionPath,
      {
        envVars,
        environmentVars,
        ...(globalsVars ? { globalsVars } : {}),
        ...(Object.keys(overrideVars).length > 0 ? { overrideVars } : {}),
        bail: Boolean(opts.bail),
        timeoutMs: numericFlag('--timeout', opts.timeout, { min: 1 }),
        allowLocalhost: Boolean(opts.allowLocalhost),
        ...(opts.allowPrivateIps ? { allowPrivateIps: true } : {}),
        filter: {
          ...(opts.folder ? { folder: opts.folder } : {}),
          ...(opts.include ? { include: opts.include } : {}),
          ...(opts.exclude ? { exclude: opts.exclude } : {}),
        },
        iterations,
        ...(opts.delayRequest !== undefined
          ? { delayRequestMs: numericFlag('--delay-request', opts.delayRequest, { min: 0 }) }
          : {}),
        ...(opts.maxIterations !== undefined
          ? {
              maxIterations: numericFlag('--max-iterations', opts.maxIterations, {
                min: 1,
                integer: true,
              }),
            }
          : {}),
        retry: {
          retries: numericFlag('--retry', opts.retry, { min: 0, integer: true }),
          retryOn: parseRetryOn(opts.retryOn),
        },
        ...(opts.sseDuration !== undefined
          ? { sseDurationMs: numericFlag('--sse-duration', opts.sseDuration, { min: 0 }) }
          : {}),
        ...(opts.sseEvents !== undefined
          ? { sseMaxEvents: numericFlag('--sse-events', opts.sseEvents, { min: 1, integer: true }) }
          : {}),
        ...(opts.wsDuration !== undefined
          ? { wsDurationMs: numericFlag('--ws-duration', opts.wsDuration, { min: 1 }) }
          : {}),
        ...(opts.wsMessages !== undefined
          ? {
              wsMaxMessages: numericFlag('--ws-messages', opts.wsMessages, {
                min: 1,
                integer: true,
              }),
            }
          : {}),
        ...(tls ? { tls } : {}),
        ...(opts.proxy ? { proxy: opts.proxy } : {}),
        ...(externalSecretResolver ? { externalSecretResolver } : {}),
        ...(opts.strictImport ? { strictImport: true } : {}),
        ...(opts.contract === false ? { contract: false } : {}),
        ...(failOnSchemaDrift ? { failOnSchemaDrift } : {}),
        ...(opts.collectionTlsOverrides === false ? { ignoreCollectionTlsOverrides: true } : {}),
        signal: interrupt.signal,
      },
      reporter
    );
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);

    process.exit(runExitCode(result, opts));
  } catch (err) {
    showCursor(); // the live dashboard hides the cursor — restore it before bailing
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

/**
 * commander gives an optional `[level]` the next bare argument, so in
 * `restura run --fail-on-schema-drift ./coll` the path lands in the level and
 * no collection is given. When that happens, and the value is not a level, it
 * is the collection path and the level is the default.
 */
export function splitSchemaDriftLevel(
  collectionPath: string | undefined,
  level: boolean | string | undefined
): { collectionPath: string | undefined; failOnSchemaDrift: boolean | string | undefined } {
  if (
    collectionPath === undefined &&
    typeof level === 'string' &&
    !SCHEMA_DRIFT_LEVELS.has(level)
  ) {
    return { collectionPath: level, failOnSchemaDrift: true };
  }
  return { collectionPath, failOnSchemaDrift: level };
}

const SCHEMA_DRIFT_LEVELS = new Set(['breaking', 'any']);

/**
 * `--env-var <kv...>` and `--reporter-output <kv...>` are variadic, so in
 * `restura run --env-var token=abc ./coll` commander hands the path to the
 * flag and no collection is given. Their values are always `key=value`, so a
 * trailing value with no `=` is the collection path: take it back.
 */
function looksLikeCollection(value: string): boolean {
  return (
    existsSync(value) ||
    /[\\/]/.test(value) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
    /\.(json|ya?ml|zip)$/i.test(value)
  );
}

export function recoverSwallowedCollection(
  opts: Pick<RunOpts, 'envVar' | 'reporterOutput'>
): string | undefined {
  for (const key of ['envVar', 'reporterOutput'] as const) {
    const values = opts[key];
    const last = values?.at(-1);
    // Only a value that looks like a collection (an existing path, a path
    // with a separator or collection extension, or a URL); a forgotten `=`
    // still gets the flag's own "expects key=value" error.
    if (values && last !== undefined && !last.includes('=') && looksLikeCollection(last)) {
      opts[key] = values.slice(0, -1);
      return last;
    }
  }
  return undefined;
}

/**
 * `--fail-on-schema-drift [level]` → the drift mode, or undefined when the
 * flag is absent. Throws (exit 2) on an unknown level.
 */
export function schemaDriftMode(value: boolean | string | undefined): SchemaDriftMode | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true || value === 'breaking') return 'breaking';
  if (value === 'any') return 'any';
  throw new Error(`--fail-on-schema-drift: unknown level "${value}" (use breaking or any)`);
}

/**
 * The exit code for a finished run (see the table in `docs/cli/README.md`).
 * `summary.total` counts executed requests only, so skipped items never satisfy
 * "at least one request ran"; with `--fail-on-skip` they fail the run.
 */
export function runExitCode(result: RunResult, opts: Pick<RunOpts, 'failOnSkip'>): 0 | 1 {
  const ok =
    !result.interrupted &&
    result.summary.passed === result.summary.total &&
    result.summary.errored === 0 &&
    result.summary.total > 0 &&
    !(opts.failOnSkip && (result.skippedItems?.length ?? 0) > 0);
  return ok ? 0 : 1;
}

/**
 * Build the reporter chain. `--reporter live,junit` makes a CompositeReporter
 * wrapping both. File reporters resolve their output path in this order:
 *   1. `--reporter-output <name>=<path>` (preferred for multi-reporter)
 *   2. `--output <path>` (legacy single-reporter shorthand)
 */
export function buildReporters(
  opts: Pick<RunOpts, 'reporter' | 'output' | 'reporterOutput'>
): Reporter {
  // Default reporter is TTY-aware: the live dashboard in an interactive
  // terminal, plain lines otherwise (piped output / CI logs).
  const spec = opts.reporter ?? (interactive ? 'tui' : 'live');
  const names = spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (names.length === 0) throw new Error('At least one reporter must be specified');

  const outputs = parseReporterOutputs(opts.reporterOutput);
  // An output path no selected reporter writes would be dropped silently:
  // the run would pass with no report file.
  for (const key of Object.keys(outputs)) {
    if (!names.includes(key)) {
      throw new Error(
        `--reporter-output ${key}=… names a reporter that is not selected (--reporter ${names.join(',')}).`
      );
    }
  }
  if (opts.output && !names.some((n) => FILE_REPORTERS.has(n))) {
    throw new Error(
      '--output needs a file reporter (json, junit or html): add e.g. --reporter json.'
    );
  }
  // Two file reporters must never write the same file: the later one would
  // silently clobber the earlier (`--reporter json,junit --output r.xml`).
  const claimed = new Map<string, string>();
  for (const name of names) {
    if (!FILE_REPORTERS.has(name)) continue;
    const path = outputs[name] ?? opts.output;
    if (!path) continue;
    const key = resolvePath(path);
    const other = claimed.get(key);
    if (other !== undefined) {
      throw new Error(
        `--reporter ${other} and ${name} would both write to ${path}. ` +
          'Give each file reporter its own path with --reporter-output <name>=<path>.'
      );
    }
    claimed.set(key, name);
  }
  const reporters = names.map((name) => buildOne(name, outputs[name] ?? opts.output));
  return reporters.length === 1 ? reporters[0]! : new CompositeReporter(reporters);
}

/**
 * Parse a numeric CLI flag, throwing a clear error (→ exit 2) on a non-finite
 * or out-of-range value instead of silently coercing to NaN. NaN would
 * otherwise disable a cap (`NaN >= 0` is false) or a timeout with no warning.
 */
function numericFlag(
  name: string,
  value: string,
  opts: { min: number; integer?: boolean }
): number {
  // `Number('')` is 0: a blank value must not quietly become "no delay" or "no retries".
  const n = value.trim() === '' ? Number.NaN : Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`${name} expects a number, got: ${value}`);
  }
  if (opts.integer && !Number.isInteger(n)) {
    throw new Error(`${name} expects a whole number, got: ${value}`);
  }
  if (n < opts.min) {
    throw new Error(`${name} must be >= ${opts.min}, got: ${value}`);
  }
  return n;
}

/** `--env-var key=value` pairs; the value may itself contain `=`. */
export function parseEnvVarFlags(pairs: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs ?? []) {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? '' : pair.slice(0, eq).trim();
    if (!key) throw new Error(`--env-var expects key=value, got: ${pair}`);
    out[key] = pair.slice(eq + 1);
  }
  return out;
}

/**
 * Newman's `--iteration-count`: without data, that many empty iterations;
 * with data, that many iterations over the rows, the last row repeating.
 */
export function withIterationCount<T extends object>(rows: T[], count: number | undefined): T[] {
  if (count === undefined) return rows;
  if (rows.length === 0) return Array.from({ length: count }, () => ({}) as T);
  return Array.from({ length: count }, (_, i) => rows[Math.min(i, rows.length - 1)]!);
}

const FILE_REPORTERS = new Set(['json', 'junit', 'html']);

function parseReporterOutputs(pairs: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs ?? []) {
    const eq = pair.indexOf('=');
    if (eq < 0) throw new Error(`--reporter-output expects key=value, got: ${pair}`);
    const key = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (!key || !val) throw new Error(`--reporter-output expects key=value, got: ${pair}`);
    out[key] = val;
  }
  return out;
}

function buildOne(name: string, outputPath: string | undefined): Reporter {
  switch (name) {
    case 'tui':
      return new TuiReporter();
    case 'live':
      return new LiveReporter();
    case 'json':
      if (!outputPath)
        throw new Error('--reporter json requires --output or --reporter-output json=<path>');
      return new JsonReporter(outputPath);
    case 'junit':
      if (!outputPath)
        throw new Error('--reporter junit requires --output or --reporter-output junit=<path>');
      return new JUnitReporter(outputPath);
    case 'html':
      if (!outputPath)
        throw new Error('--reporter html requires --output or --reporter-output html=<path>');
      return new HtmlReporter(outputPath);
    case 'stats':
      return new StatsReporter();
    default:
      throw new Error(
        `Unknown reporter '${name}'. Use one of: tui | live | json | junit | html | stats`
      );
  }
}
