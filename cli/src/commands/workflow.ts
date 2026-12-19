import { readFile, stat, writeFile } from 'node:fs/promises';
import { isKafkaSaslMechanism } from '@shared/arazzo/broker-login';
import { parseStructuredText } from '@shared/arazzo/document';
import type { ArazzoIssue } from '@shared/arazzo/validate';
import type { Command } from 'commander';
import { runArazzoWorkflow } from '../runner/arazzoRunner.js';
import { loadEnv } from '../runner/envLoader.js';
import type { CliBrokerLogin } from '../runner/executors/broker-guard.js';
import { runOwsWorkspaceWorkflow } from '../runner/owsWorkspaceRunner.js';
import { buildReporters } from './run.js';

export interface OwsWorkflowCommandOpts {
  env?: string;
  timeout: string;
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
  allowMutations?: boolean;
}

export interface OwsWorkflowCommandDependencies {
  loadEnv: typeof loadEnv;
  runOwsWorkspaceWorkflow: typeof runOwsWorkspaceWorkflow;
}

const defaultDependencies: OwsWorkflowCommandDependencies = {
  loadEnv,
  runOwsWorkspaceWorkflow,
};

function positiveTimeout(value: string): number {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error(`--timeout expects a positive number, got: ${value}`);
  }
  return timeout;
}

/**
 * Execute the public CLI OWS surface. The runner itself owns parsing,
 * profile validation, binding resolution, and protocol dispatch; this command
 * deliberately only supplies CLI-owned options and environment values.
 */
export async function executeOwsWorkflowCommand(
  workspace: string,
  workflowId: string,
  opts: OwsWorkflowCommandOpts,
  dependencies: OwsWorkflowCommandDependencies = defaultDependencies
): Promise<0 | 1> {
  const variables = opts.env ? await dependencies.loadEnv(opts.env, { expandEnvVars: true }) : {};
  const timeoutMs = positiveTimeout(opts.timeout);
  // Ctrl-C / SIGTERM stop the workflow cooperatively (result status `stopped`,
  // exit 1) instead of killing the process mid-call.
  const interrupt = new AbortController();
  const onSignal = (): void => interrupt.abort(new Error('Workflow interrupted'));
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const result = await dependencies.runOwsWorkspaceWorkflow(workspace, workflowId, {
      variables,
      timeoutMs,
      allowLocalhost: Boolean(opts.allowLocalhost),
      ...(opts.allowPrivateIps ? { allowPrivateIps: true } : {}),
      allowMutations: Boolean(opts.allowMutations),
      signal: interrupt.signal,
    });
    return result.status === 'success' ? 0 : 1;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

export interface ArazzoWorkflowCommandOpts {
  timeout: string;
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
  input?: string;
  server?: string[];
  source?: string[];
  brokerAuth?: string[];
  reporter?: string;
  output?: string;
  reporterOutput?: string[];
  outputs?: string;
}

export interface ArazzoWorkflowCommandDependencies {
  runArazzoWorkflow: typeof runArazzoWorkflow;
  buildReporters: typeof buildReporters;
  readInput(path: string): Promise<unknown>;
  writeOutputs(path: string, text: string): Promise<void>;
  log(line: string): void;
}

const defaultArazzoDependencies: ArazzoWorkflowCommandDependencies = {
  runArazzoWorkflow,
  buildReporters,
  async readInput(path) {
    return parseStructuredText(await readFile(path, 'utf8'), `Input file ${path}`);
  },
  writeOutputs: (path, text) => writeFile(path, text, 'utf8'),
  log: (line) => console.error(line),
};

/** `name=value` pairs; the value may contain `=`. */
export function parsePairs(flag: string, pairs: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs ?? []) {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? '' : pair.slice(0, eq).trim();
    if (!key || eq === pair.length - 1) throw new Error(`${flag} expects name=value, got: ${pair}`);
    out[key] = pair.slice(eq + 1);
  }
  return out;
}

const MQTT_LOGIN = 'basic';
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * `--broker-auth <source[.server]>=<mechanism>:<username>:<ENV_VAR>`. The
 * mechanism is `plain`, `scram-sha-256` or `scram-sha-512` for Kafka and
 * `basic` for MQTT; the password is read from ENV_VAR when the broker is
 * dialled, so it never appears in the command line, shell history or reports.
 */
export function parseBrokerLogins(pairs: string[] | undefined): Record<string, CliBrokerLogin> {
  const out: Record<string, CliBrokerLogin> = {};
  for (const [key, value] of Object.entries(parsePairs('--broker-auth', pairs))) {
    const parts = value.split(':');
    const mechanism = (parts.shift() ?? '').toUpperCase();
    const passwordEnv = parts.pop() ?? '';
    const username = parts.join(':');
    if (!username || !ENV_NAME.test(passwordEnv)) {
      throw new Error(
        `--broker-auth expects name=<mechanism>:<username>:<ENV_VAR>, got a value for ${key} that does not match.`
      );
    }
    if (mechanism === MQTT_LOGIN.toUpperCase()) {
      out[key] = { username, passwordEnv };
    } else if (isKafkaSaslMechanism(mechanism)) {
      out[key] = { username, mechanism, passwordEnv };
    } else {
      throw new Error(
        `--broker-auth mechanism for ${key} must be plain, scram-sha-256, scram-sha-512 (Kafka) or basic (MQTT).`
      );
    }
  }
  return out;
}

function formatIssue(issue: ArazzoIssue): string {
  const scope = issue.workflowId ? ` [${issue.workflowId}]` : '';
  return `  ${issue.severity === 'error' ? '✗' : '!'} ${issue.code}${scope} ${issue.path}: ${issue.message}`;
}

/**
 * Run one workflow of an Arazzo Description (1.0 / 1.1). Exit codes: 0 when
 * the workflow succeeds, 1 when it fails or is interrupted, 2 when it cannot
 * start (bad flags, unreadable files, blocking validation issues).
 */
export async function executeArazzoWorkflowCommand(
  file: string,
  workflowId: string | undefined,
  opts: ArazzoWorkflowCommandOpts,
  dependencies: ArazzoWorkflowCommandDependencies = defaultArazzoDependencies
): Promise<0 | 1 | 2> {
  const timeoutMs = positiveTimeout(opts.timeout);
  const serverOverrides = parsePairs('--server', opts.server);
  const sourceOverrides = parsePairs('--source', opts.source);
  const brokerLogins = parseBrokerLogins(opts.brokerAuth);
  const rawInputs = opts.input ? await dependencies.readInput(opts.input) : {};
  if (typeof rawInputs !== 'object' || rawInputs === null || Array.isArray(rawInputs)) {
    throw new Error('--input must contain a JSON or YAML object.');
  }
  const reporter = dependencies.buildReporters({
    ...(opts.reporter ? { reporter: opts.reporter } : {}),
    ...(opts.output ? { output: opts.output } : {}),
    ...(opts.reporterOutput ? { reporterOutput: opts.reporterOutput } : {}),
  });
  const interrupt = new AbortController();
  const onSignal = (): void => interrupt.abort(new Error('Workflow interrupted'));
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const outcome = await dependencies.runArazzoWorkflow(file, {
      ...(workflowId ? { workflowId } : {}),
      inputs: rawInputs as Record<string, unknown>,
      serverOverrides,
      sourceOverrides,
      ...(Object.keys(brokerLogins).length > 0 ? { brokerLogins } : {}),
      timeoutMs,
      allowLocalhost: Boolean(opts.allowLocalhost),
      ...(opts.allowPrivateIps ? { allowPrivateIps: true } : {}),
      signal: interrupt.signal,
      reporter,
    });
    const relevant = outcome.issues.filter(
      (issue) =>
        !issue.workflowId ||
        !workflowId ||
        issue.workflowId === workflowId ||
        issue.severity === 'error'
    );
    if (relevant.length > 0) {
      dependencies.log('Arazzo validation:');
      for (const issue of relevant) dependencies.log(formatIssue(issue));
    }
    if (!outcome.execution) {
      dependencies.log('✗ The workflow was not run: fix the errors above.');
      return 2;
    }
    if (opts.outputs) {
      await dependencies.writeOutputs(
        opts.outputs,
        `${JSON.stringify(outcome.execution.outputs, null, 2)}\n`
      );
    }
    if (outcome.execution.status !== 'success') {
      dependencies.log(
        `✗ Workflow ${outcome.execution.workflowId} ${outcome.execution.status}: ${outcome.execution.error ?? ''}`
      );
      return 1;
    }
    return 0;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

const collect = (value: string, previous: string[] = []) => [...previous, value];

/** Register `restura workflow run <target> [workflow-id]` (Arazzo file or OWS workspace). */
export function registerWorkflowCommand(program: Command): void {
  program
    .command('workflow')
    .description(
      'Run an Arazzo workflow file, or a validated OWS workflow from an OpenCollection workspace'
    )
    .command('run')
    .description(
      'Run an Arazzo 1.0/1.1 workflow (target is a .yaml/.json file) or a binding-only OWS workflow (target is a workspace directory)'
    )
    .argument('<target>', 'Arazzo Description file, or OpenCollection workspace directory')
    .argument('[workflow-id]', 'Workflow to run (optional for a one-workflow Arazzo file)')
    .option('--env <file>', 'OWS: path to env file (json or yaml)')
    .option('--input <file>', 'Arazzo: workflow inputs (json or yaml object)')
    .option(
      '--server <name=url>',
      'Arazzo: base or broker URL for a source (repeatable; name or name.server)',
      collect
    )
    .option(
      '--broker-auth <name=mechanism:user:ENV>',
      'Arazzo: broker login for a source or source.server (repeatable). Mechanism plain, scram-sha-256 or scram-sha-512 (Kafka) or basic (MQTT); the password is read from ENV',
      collect
    )
    .option(
      '--source <name=location>',
      'Arazzo: replace a source description location (repeatable)',
      collect
    )
    .option(
      '-r, --reporter <names>',
      'Arazzo: reporters (tui, live, json, junit, html; comma-separated)'
    )
    .option('-o, --output <path>', 'Arazzo: output path for a single file reporter')
    .option(
      '--reporter-output <name=path>',
      'Arazzo: per-reporter output path (repeatable)',
      collect
    )
    .option('--outputs <file>', 'Arazzo: write the workflow outputs as JSON to this file')
    .option('--timeout <ms>', 'Workflow timeout cap', '30000')
    .option('--allow-localhost', 'Permit localhost / 127.0.0.1 targets (off by default)', false)
    .option(
      '--allow-private-ips',
      'Permit private-network targets (RFC1918, CGNAT, link-local). Cloud metadata is always blocked',
      false
    )
    .option('--allow-mutations', 'Permit saved GraphQL mutation calls (off by default)', false)
    .action(
      async (
        target: string,
        workflowId: string | undefined,
        opts: OwsWorkflowCommandOpts & ArazzoWorkflowCommandOpts
      ) => {
        try {
          const info = await stat(target);
          if (info.isFile()) {
            process.exitCode = await executeArazzoWorkflowCommand(target, workflowId, opts);
            return;
          }
          if (!workflowId) throw new Error('An OWS workspace run needs a <workflow-id>.');
          process.exitCode = await executeOwsWorkflowCommand(target, workflowId, opts);
        } catch (error) {
          console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 2;
        }
      }
    );
}
