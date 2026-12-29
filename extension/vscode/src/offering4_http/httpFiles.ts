import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';
import { type HttpFilePlan, httpFileUses } from '../../../../shared/collections/http-file';
import { formatAssertion } from '../offering2_test/cliResult';
import { classifyOutcome } from '../offering2_test/outcome';
import { runViaShell, type ShellRunOptions } from '../offering2_test/shellRunner';
import { showError, showResponse } from '../offering3_codelens/responsePanel';
import { getHttpFilesSetting, getResturaSettings, workspaceFolderOf } from '../util/settings';
import { resolveCliCommand } from '../workspace/cliResolver';
import { openHttpDocument, planAtLine, readHttpDocument } from './httpDocument';
import {
  expandHttpFileEnvironment,
  findHttpEnvironmentFile,
  HTTP_ENVIRONMENT_FILE,
  listHttpEnvironments,
  loadHttpFileEnvironment,
} from './httpEnvironment';
import { machineReads, ResponseMemory, sendHttpFileRequest } from './httpSend';

const REST_CLIENT = 'humao.rest-client';
const NO_ENVIRONMENT = 'No environment';

const folderOf = (path: string): string => workspaceFolderOf(path)?.uri.fsPath ?? dirname(path);

/** Send, Run test and the environment of `.http` files. */
export class HttpFiles implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private readonly responses = new Map<string, ResponseMemory>();
  private readonly context: vscode.ExtensionContext;
  private readonly output: vscode.OutputChannel;

  constructor(context: vscode.ExtensionContext, output: vscode.OutputChannel) {
    this.context = context;
    this.output = output;
    const refresh = () => this.changed.fire();
    const environments = vscode.workspace.createFileSystemWatcher(`**/${HTTP_ENVIRONMENT_FILE}`);
    environments.onDidCreate(refresh);
    environments.onDidChange(refresh);
    environments.onDidDelete(refresh);
    context.subscriptions.push(
      this.changed,
      environments,
      vscode.languages.registerCodeLensProvider(
        { pattern: '**/*.{http,rest}', scheme: 'file' },
        this
      ),
      vscode.extensions.onDidChange(refresh),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('restura')) refresh();
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => this.responses.delete(doc.uri.fsPath))
    );
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const path = document.uri.fsPath;
    const setting = getHttpFilesSetting(path);
    if (setting === 'off') return [];
    // The REST Client puts a "Send Request" of its own on the same line.
    const send = setting === 'on' || !vscode.extensions.getExtension(REST_CLIENT);
    const lenses: vscode.CodeLens[] = [];
    const add = (line: number, title: string, command: string, tooltip?: string) =>
      lenses.push(
        new vscode.CodeLens(new vscode.Range(line - 1, 0, line - 1, 0), {
          title,
          command,
          ...(tooltip ? { tooltip } : {}),
          arguments: [document.uri, line],
        })
      );
    const { plans } = readHttpDocument(path, document.getText());
    if (plans.length === 0) return [];
    const { names, name } = await this.environment(path);
    if (names.length > 0) {
      add(
        1,
        `$(server-environment) ${name ?? NO_ENVIRONMENT}`,
        'restura.selectEnvironment',
        'Environment for Send and Run test'
      );
    }
    for (const { lines } of plans) {
      if (send) add(lines.request, '$(play) Send', 'restura.sendRequest');
      add(lines.request, '$(beaker) Run test', 'restura.runRequestAsTest');
    }
    return lenses;
  }

  async pickEnvironment(path: string): Promise<void> {
    const { file, names, name } = await this.environment(path);
    if (!file || names.length === 0) {
      void vscode.window.showInformationMessage(
        `Restura: there is no ${HTTP_ENVIRONMENT_FILE} with environments for this file.`
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      [undefined, ...names].map((entry) => ({
        label: entry ?? NO_ENVIRONMENT,
        entry,
        ...(entry === name ? { description: 'current' } : {}),
      })),
      { title: `Environment from ${basename(file)}` }
    );
    if (!picked) return;
    await this.context.workspaceState.update(environmentKey(file), picked.entry);
    this.changed.fire();
  }

  async send(document: vscode.TextDocument, line: number): Promise<void> {
    const path = document.uri.fsPath;
    const read = await openHttpDocument(path, document.getText(), folderOf(path));
    const plan = planAtLine(read, line);
    if (!plan) {
      void vscode.window.showWarningMessage('Restura: no request at this line.');
      return;
    }
    if (!(await confirmSend([plan]))) return;
    let environment: Awaited<ReturnType<typeof loadHttpFileEnvironment>>;
    try {
      const { file, name, workspace } = await this.environment(path);
      environment = await loadHttpFileEnvironment(file, name, workspace);
    } catch (err) {
      showError(this.context, plan.name, `Environment file: ${(err as Error).message}`, []);
      return;
    }
    const allowedNames = await this.allowMachineReads(path, [
      ...(environment.machineNames ?? []),
      ...machineReads(plan, environment.variables).map(({ name }) => name),
    ]);
    if (!allowedNames) return;
    const responses = this.responses.get(path) ?? new ResponseMemory();
    this.responses.set(path, responses);

    const outcome = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Restura: sending ${plan.name}…`,
        cancellable: true,
      },
      async (_progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        const sent = await sendHttpFileRequest(read, plan, {
          ...getResturaSettings(path),
          environment: expandHttpFileEnvironment(environment),
          allowedNames,
          responses,
          signal: controller.signal,
        });
        return token.isCancellationRequested ? undefined : sent;
      }
    );
    if (!outcome) return;
    if (outcome.ok) {
      showResponse(this.context, plan.name, outcome.response, outcome.warnings, outcome.url);
      return;
    }
    showError(this.context, plan.name, outcome.error, outcome.warnings);
    if (outcome.sendFirst) await this.offer(document, plan, outcome.sendFirst);
  }

  /** Runs one request, and the ones it reads from, through the CLI. */
  async runTest(document: vscode.TextDocument, line: number): Promise<void> {
    const path = document.uri.fsPath;
    // The CLI reads the file; without this the lines would not match.
    if (document.isDirty && !(await document.save())) return;
    const plan = planAtLine(readHttpDocument(path, document.getText()), line);
    if (!plan) {
      void vscode.window.showWarningMessage('Restura: no request at this line.');
      return;
    }
    let options: ShellRunOptions | undefined;
    try {
      options = await this.runOptions(path, [plan]);
    } catch (err) {
      showError(this.context, plan.name, `Environment file: ${(err as Error).message}`, []);
    }
    if (!options) return;
    const run = options;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `Restura: running ${plan.name}…` },
      async () => {
        try {
          const result = await runViaShell(run);
          const match = result.requests.find((r) => r.line === plan.lines.request);
          if (!match) {
            void vscode.window.showWarningMessage(`Restura: no result for ${plan.name}.`);
            return;
          }
          const outcome = classifyOutcome(match);
          this.output.appendLine(`[${new Date().toISOString()}] ${plan.name}: ${outcome.kind}`);
          for (const a of match.assertions ?? []) this.output.appendLine(`  ${formatAssertion(a)}`);
          if (outcome.kind === 'passed') {
            void vscode.window.showInformationMessage(
              `✓ ${plan.name} passed (${outcome.durationMs} ms)`
            );
          } else {
            this.output.show(true);
            void vscode.window.showErrorMessage(
              `✗ ${plan.name} ${outcome.kind}: ${outcome.message}`
            );
          }
        } catch (err) {
          void vscode.window.showErrorMessage(
            `Restura: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    );
  }

  /**
   * How to run `plans` with the CLI. Undefined when the user said no to a request that
   * wants a confirmation, or to a name that the file reads from the machine.
   */
  async runOptions(
    path: string,
    plans: readonly HttpFilePlan[]
  ): Promise<ShellRunOptions | undefined> {
    const { allowLocalhost, allowPrivateIPs } = getResturaSettings(path);
    const { file, flat, name, workspace } = await this.environment(path);
    const environment = await loadHttpFileEnvironment(file, name, workspace);
    const all = [...withSources(plans, environment.variables)];
    if (!(await confirmSend(all))) return undefined;
    const reads = all.flatMap((plan) => machineReads(plan, environment.variables));
    // The CLI replaces `${NAME}` in the flat file it is given.
    const allowEnv = await this.allowMachineReads(path, [
      ...(environment.machineNames ?? []),
      ...reads.map((read) => read.name),
    ]);
    if (!allowEnv) return undefined;
    return {
      cliCommand: resolveCliCommand(path),
      collectionDir: path,
      // The CLI lets bodies name files inside its working directory.
      cwd: folderOf(path),
      allowLocalhost,
      allowPrivateIPs,
      lines: plans.map((plan) => plan.lines.request),
      ...(file && (flat || name !== undefined) ? { envFile: file } : {}),
      ...(name === undefined ? {} : { envName: name }),
      allowEnv: [...allowEnv],
    };
  }

  /** `restura.env` when set, else the nearest environment file. It must be in `workspace`, if given. */
  private async environment(path: string): Promise<{
    file: string | undefined;
    /** It has no environments to choose from: its values always apply. */
    flat?: boolean;
    names: string[];
    name: string | undefined;
    workspace?: string;
  }> {
    const { envFile: chosen, envFileFromWorkspace } = getResturaSettings(path);
    const file = chosen || findHttpEnvironmentFile(path, folderOf(path));
    if (!file) return { file: undefined, names: [], name: undefined };
    // Only the user can choose a file outside the workspace.
    const workspace = chosen && !envFileFromWorkspace ? undefined : folderOf(path);
    const listed = await listHttpEnvironments(file, workspace).catch((): string[] => []);
    const names = listed ?? [];
    const picked = this.context.workspaceState.get<string>(environmentKey(file));
    return {
      file,
      flat: listed === undefined,
      names,
      name: picked && names.includes(picked) ? picked : undefined,
      ...(workspace === undefined ? {} : { workspace }),
    };
  }

  private allowedNames(path: string): ReadonlySet<string> {
    return new Set(this.context.workspaceState.get<string[]>(allowedKey(path)));
  }

  private async allowMachineReads(
    path: string,
    names: readonly string[]
  ): Promise<ReadonlySet<string> | undefined> {
    const allowed = new Set(this.allowedNames(path));
    for (const name of names) {
      if (allowed.has(name)) continue;
      const answer = await vscode.window.showWarningMessage(
        `Let ${basename(path)} read ${name} from your environment?`,
        {
          modal: true,
          detail:
            'The file can send the value anywhere. If you allow it, you are not asked again for this file and name.',
        },
        'Allow'
      );
      if (answer !== 'Allow') return undefined;
      allowed.add(name);
      await this.context.workspaceState.update(allowedKey(path), [...allowed]);
    }
    return allowed;
  }

  private async offer(document: vscode.TextDocument, plan: HttpFilePlan, first: HttpFilePlan) {
    const button = `Send ${first.name}`;
    const answer = await vscode.window.showWarningMessage(
      `${plan.name} uses the response to ${first.name}. Send ${first.name} first.`,
      button
    );
    if (answer === button) await this.send(document, first.lines.request);
  }
}

const environmentKey = (file: string) => `restura.httpEnvironment:${file}`;
const allowedKey = (path: string) => `restura.httpAllowedNames:${path}`;

/** Asks about the ones marked `# @note`. */
async function confirmSend(plans: readonly HttpFilePlan[]): Promise<boolean> {
  const marked = plans.filter(({ issues }) => issues.some(({ kind }) => kind === 'confirm'));
  if (marked.length === 0) return true;
  const answer = await vscode.window.showWarningMessage(
    `Send ${marked.map(({ name }) => name).join(', ')}?`,
    { modal: true, detail: 'The file asks for a confirmation first (# @note).' },
    'Send'
  );
  return answer === 'Send';
}

/** `plans` and every request that they read from, with the values of `known` in place. */
function withSources(
  plans: readonly HttpFilePlan[],
  known: Readonly<Record<string, string>>
): Set<HttpFilePlan> {
  const all = new Set(plans);
  // A set also visits what is added on the way.
  for (const plan of all) {
    const uses = httpFileUses(plan, known);
    for (const { token, source } of plan.needs) if (uses.has(token)) all.add(source);
  }
  return all;
}

/** The line to act on: the lens's, else the cursor's. */
export function lineOf(document: vscode.TextDocument, arg: unknown): number {
  if (typeof arg === 'number') return arg;
  const editor = vscode.window.activeTextEditor;
  return editor?.document === document ? editor.selection.active.line + 1 : 1;
}
