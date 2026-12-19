#!/usr/bin/env node
import { Command, type CommanderError } from 'commander';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { version } from '../package.json';
import { registerAgentCommand } from './commands/agent.js';
import { registerContractImpactCommand } from './commands/contractImpact.js';
import { registerEvalCommand } from './commands/eval.js';
import { registerImportCommand } from './commands/import.js';
import { registerMigrationCommand } from './commands/inspectMigration.js';
import { registerMcpCommand } from './commands/mcp.js';
import { registerRegressionCommand } from './commands/regression.js';
import { registerRunCommand } from './commands/run.js';
import { registerWorkflowCommand } from './commands/workflow.js';
import { interactive } from './ui/colors.js';

// Honour HTTP_PROXY / HTTPS_PROXY / NO_PROXY for all outbound requests — the
// behaviour every other CLI behind a corporate proxy has. undici's
// EnvHttpProxyAgent reads these vars (incl. lowercase) and applies the
// NO_PROXY bypass; the CLI fetcher dispatches through undici's global
// dispatcher, so installing it here covers every request. No-op when neither
// proxy var is set.
if (
  process.argv[2] !== 'regression' &&
  (process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy)
) {
  setGlobalDispatcher(new EnvHttpProxyAgent());
}

const program = new Command();
program.name('restura').description('Restura CLI — run API collections in CI').version(version);
// Commander exits 1 on a usage error (unknown option, missing argument,
// unknown command), but 1 is every command's "the run failed" verdict. Exit 2
// instead, as the README documents for bad flags. Set before the commands are
// registered so each inherits it; `regression` sets its own (a JSON report).
// Help and version (exit 0) keep commander's behaviour.
program.exitOverride((error: CommanderError) => {
  if (error.exitCode !== 0) process.exit(2);
});

registerRunCommand(program);
registerAgentCommand(program);
registerContractImpactCommand(program);
registerEvalCommand(program);
registerMigrationCommand(program);
registerMcpCommand(program);
registerWorkflowCommand(program);
registerImportCommand(program);
registerRegressionCommand(program);

// Bare `restura` (no args) launches the interactive run wizard in a terminal by
// routing through the `run` action (which detects the missing collection and
// prompts). Piped/CI invocations print help instead — never block on stdin.
// `parseAsync`, not `parse`: the actions are async, so a rejection must be
// awaited here rather than escaping as an unhandled rejection.
const argv = process.argv.length === 2 ? [...process.argv, 'run'] : process.argv;
if (process.argv.length === 2 && !interactive) {
  program.outputHelp();
  process.exit(0);
}
try {
  await program.parseAsync(argv);
} catch (err) {
  // An unexpected throw is an internal error (2), never a "requests failed" verdict (1).
  process.stderr.write(`[restura] error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 2;
}
