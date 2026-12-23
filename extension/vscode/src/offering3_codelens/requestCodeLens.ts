import * as vscode from 'vscode';
import { formatAssertion, indexResults, resultKey } from '../offering2_test/cliResult';
import { classifyOutcome } from '../offering2_test/outcome';
import { selectRequests } from '../offering2_test/selection';
import { runViaShell, ShellRunError } from '../offering2_test/shellRunner';
import { getResturaSettings } from '../util/settings';
import { resolveCliCommand } from '../workspace/cliResolver';
import { classifyOcFile, REQUEST_CAPABILITIES } from '../workspace/collectionDetector';
import { findCollectionRoot } from '../workspace/collectionLocate';
import { scanCollection } from '../workspace/collectionScanner';
import { showError, showResponse } from './responsePanel';
import { sendRequest } from './sendInspect';

class RequestCodeLensProvider implements vscode.CodeLensProvider {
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

export function registerCodeLens(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Restura');
  context.subscriptions.push(output);

  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider(
      { language: 'yaml', scheme: 'file' },
      new RequestCodeLensProvider()
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('restura.sendRequest', async (arg: unknown) => {
      const doc = await resolveTargetUri(arg);
      if (!doc) return;
      const classified = classifyOcFile(doc.uri.fsPath, doc.getText());
      const name = classified.kind === 'request' ? classified.name : doc.uri.fsPath;

      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `Restura: sending ${name}…` },
        async () => {
          const outcome = await sendRequest(
            doc.uri.fsPath,
            doc.getText(),
            getResturaSettings(doc.uri.fsPath)
          );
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
    vscode.commands.registerCommand('restura.runRequestAsTest', async (arg: unknown) => {
      const doc = await resolveTargetUri(arg);
      if (!doc) return;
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
        void vscode.window.showWarningMessage('Restura: this request is not runnable by the CLI.');
        return;
      }

      const { allowLocalhost, allowPrivateIPs, envFile } = getResturaSettings(root);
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
    })
  );
}
