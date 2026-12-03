import type { Command } from 'commander';
import { loadEnv } from '../runner/envLoader.js';
import { runOwsWorkspaceWorkflow } from '../runner/owsWorkspaceRunner.js';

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

/** Register `restura workflow run <workspace> <workflow-id>`. */
export function registerWorkflowCommand(program: Command): void {
  program
    .command('workflow')
    .description('Discover and run a validated OWS workflow from an OpenCollection workspace')
    .command('run')
    .description('Run a binding-only OWS workflow')
    .argument('<workspace>', 'OpenCollection workspace directory containing opencollection.yml')
    .argument('<workflow-id>', 'Portable workflow artifact identifier')
    .option('--env <file>', 'Path to env file (json or yaml)')
    .option('--timeout <ms>', 'Workflow timeout cap', '30000')
    .option('--allow-localhost', 'Permit localhost / 127.0.0.1 targets (off by default)', false)
    .option(
      '--allow-private-ips',
      'Permit private-network targets (RFC1918, CGNAT, link-local). Cloud metadata is always blocked',
      false
    )
    .option('--allow-mutations', 'Permit saved GraphQL mutation calls (off by default)', false)
    .action(async (workspace: string, workflowId: string, opts: OwsWorkflowCommandOpts) => {
      try {
        process.exitCode = await executeOwsWorkflowCommand(workspace, workflowId, opts);
      } catch (error) {
        console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
      }
    });
}
