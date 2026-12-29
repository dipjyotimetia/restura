import * as vscode from 'vscode';
import { isHttpFile } from '../../../../shared/collections/http-file';
import { formatAssertion, indexResults, resultKey } from '../offering2_test/cliResult';
import { classifyOutcome } from '../offering2_test/outcome';
import { selectRequests } from '../offering2_test/selection';
import { runViaShell, ShellRunError } from '../offering2_test/shellRunner';
import { type HttpFiles, lineOf } from '../offering4_http/httpFiles';
import { getResturaSettings } from '../util/settings';
import { resolveCliCommand } from '../workspace/cliResolver';
import { classifyOcFile, REQUEST_CAPABILITIES } from '../workspace/collectionDetector';
import { findCollectionRoot } from '../workspace/collectionLocate';
import { scanCollection } from '../workspace/collectionScanner';
import type { EnvironmentChoice } from '../workspace/environmentChoice';
import { listEnvironments } from '../workspace/environments';
import { showError, showResponse } from './responsePanel';
import { sendRequest } from './sendInspect';

class RequestCodeLensProvider implements vscode.CodeLensProvider {
  readonly onDidChangeCodeLenses: vscode.Event<void>;
  private readonly environment: EnvironmentChoice;

  constructor(environment: EnvironmentChoice) {
    this.environment = environment;
    this.onDidChangeCodeLenses = environment.onDidChange;
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.uri.scheme !== 'file') return [];
    const classified = classifyOcFile(document.uri.fsPath, document.getText());
    if (classified.kind !== 'request') return [];

    const caps = REQUEST_CAPABILITIES[classified.type];
    const range = new vscode.Range(0, 0, 0, 0);
    const lenses: vscode.CodeLens[] = [];
    if (caps.sendable) {
      lenses.push(
        new vscode.CodeLens(range, {
          title: '$(play) Send',
          command: 'restura.sendRequest',
          arguments: [document.uri],
        })
      );
    }
    const root = caps.sendable ? findCollectionRoot(document.uri.fsPath) : undefined;
    const environments = root ? listEnvironments(root) : undefined;
    // With only the one that applies anyway there is nothing to pick.
    const canPick = environments?.names.some((name) => name !== environments.fallback);
    if (root && environments && canPick) {
      lenses.push(
        new vscode.CodeLens(range, {
          title: `$(server-environment) ${this.environment.current(root, environments) ?? 'No environment'}`,
          tooltip: 'Environment for Send and Run test',
          command: 'restura.selectEnvironment',
          arguments: [document.uri],
        })
      );
    }
    if (caps.runnableByCli) {
      lenses.push(
        new vscode.CodeLens(range, {
          title: '$(beaker) Run test',
          command: 'restura.runRequestAsTest',
          arguments: [document.uri],
        })
      );
    }
    return lenses;
  }
}

async function resolveTargetUri(arg: unknown): Promise<vscode.TextDocument | undefined> {
  if (arg instanceof vscode.Uri) return vscode.workspace.openTextDocument(arg);
  return vscode.window.activeTextEditor?.document;
}

export function registerCodeLens(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
  httpFiles: HttpFiles,
  environment: EnvironmentChoice
): void {
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider(
      { language: 'yaml', scheme: 'file' },
      new RequestCodeLensProvider(environment)
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('restura.selectEnvironment', async (arg: unknown) => {
      const doc = await resolveTargetUri(arg);
      if (!doc) return;
      if (isHttpFile(doc.uri.fsPath)) return httpFiles.pickEnvironment(doc.uri.fsPath);
      const root = findCollectionRoot(doc.uri.fsPath);
      if (root) await environment.pick(root);
      else {
        void vscode.window.showWarningMessage(
          'Restura: no opencollection.yml found for this file.'
        );
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('restura.sendRequest', async (arg: unknown, line: unknown) => {
      const doc = await resolveTargetUri(arg);
      if (!doc) return;
      if (isHttpFile(doc.uri.fsPath)) return httpFiles.send(doc, lineOf(doc, line));
      const classified = classifyOcFile(doc.uri.fsPath, doc.getText());
      const name = classified.kind === 'request' ? classified.name : doc.uri.fsPath;

      await vscode.window.withProgress(
        {
          // The one location with a Cancel button.
          location: vscode.ProgressLocation.Notification,
          title: `Restura: sending ${name}…`,
          cancellable: true,
        },
        async (_progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => controller.abort());
          const root = findCollectionRoot(doc.uri.fsPath);
          const outcome = await sendRequest(doc.uri.fsPath, doc.getText(), {
            ...getResturaSettings(doc.uri.fsPath),
            environment: root ? environment.picked(root) : undefined,
            signal: controller.signal,
          });
          if (token.isCancellationRequested) return;
          if (outcome.ok) {
            showResponse(context, name, outcome.response, outcome.warnings, outcome.url);
          } else {
            showError(context, name, outcome.error, outcome.warnings);
          }
        }
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'restura.runRequestAsTest',
      async (arg: unknown, line: unknown) => {
        const doc = await resolveTargetUri(arg);
        if (!doc) return;
        if (isHttpFile(doc.uri.fsPath)) return httpFiles.runTest(doc, lineOf(doc, line));
        const filePath = doc.uri.fsPath;
        const root = findCollectionRoot(filePath);
        if (!root) {
          void vscode.window.showWarningMessage(
            'Restura: no opencollection.yml found for this file.'
          );
          return;
        }

        const scanned = await scanCollection(root);
        const target = scanned.find((r) => r.filePath === filePath);
        if (!target) {
          void vscode.window.showWarningMessage(
            'Restura: this request is not runnable by the CLI.'
          );
          return;
        }

        const { allowLocalhost, allowPrivateIPs, envFile } = getResturaSettings(root);
        const envName = environment.picked(root);
        const targetKey = resultKey(target.folderPath, target.name);
        const occurrence = scanned
          .filter((r) => resultKey(r.folderPath, r.name) === targetKey)
          .indexOf(target);

        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Window, title: `Restura: running ${target.name}…` },
          async () => {
            try {
              const result = await runViaShell({
                cliCommand: resolveCliCommand(root),
                collectionDir: root,
                allowLocalhost,
                allowPrivateIPs,
                ...selectRequests([target], scanned),
                ...(envFile ? { envFile } : {}),
                ...(envName === undefined ? {} : { envName }),
              });
              const match = indexResults(result.requests).get(targetKey)?.[occurrence];
              if (!match) {
                void vscode.window.showWarningMessage(`Restura: no result for ${target.name}.`);
                return;
              }
              const outcome = classifyOutcome(match);
              output.appendLine(`[${new Date().toISOString()}] ${target.name}: ${outcome.kind}`);
              for (const a of match.assertions ?? []) {
                output.appendLine(`  ${formatAssertion(a)}`);
              }
              if (outcome.kind === 'passed') {
                void vscode.window.showInformationMessage(
                  `✓ ${target.name} passed (${outcome.durationMs} ms)`
                );
              } else {
                output.show(true);
                void vscode.window.showErrorMessage(
                  `✗ ${target.name} ${outcome.kind}: ${outcome.message}`
                );
              }
            } catch (err) {
              const message = err instanceof ShellRunError ? err.message : String(err);
              void vscode.window.showErrorMessage(`Restura: ${message}`);
            }
          }
        );
      }
    )
  );
}
