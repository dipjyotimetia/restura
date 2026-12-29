import * as vscode from 'vscode';
import { registerDiagnostics } from './offering1_lang/diagnostics';
import { registerTestController } from './offering2_test/testController';
import { registerCodeLens } from './offering3_codelens/requestCodeLens';
import { HttpFiles } from './offering4_http/httpFiles';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Restura');
  context.subscriptions.push(output);

  // Offering 4 — .http files: Send, Run test, environments.
  const httpFiles = new HttpFiles(context, output);

  // Offering 1 — OpenCollection language support (schema diagnostics).
  registerDiagnostics(context);

  // Offering 2a — Test Explorer backed by the restura CLI (shell-out).
  registerTestController(context, httpFiles);

  // Offering 3 — CodeLens Send / Run test + response webview.
  registerCodeLens(context, output, httpFiles);
}

export function deactivate(): void {
  // Disposables are tracked on context.subscriptions; nothing extra to tear down.
}
