import * as vscode from 'vscode';
import { isHttpFile } from '../../../../shared/collections/http-file';
import { httpDocumentIssues } from '../offering4_http/httpDocument';
import { getHttpFilesSetting } from '../util/settings';
import { validateOcDocument } from './validate';

function isYamlDoc(doc: vscode.TextDocument): boolean {
  if (doc.languageId === 'yaml') return true;
  const p = doc.uri.fsPath.toLowerCase();
  return p.endsWith('.yaml') || p.endsWith('.yml');
}

/** What Restura won't send, and what it leaves out, in a `.http` file. */
function httpDiagnostics(doc: vscode.TextDocument): vscode.Diagnostic[] {
  if (getHttpFilesSetting(doc.uri.fsPath) === 'off') return [];
  return httpDocumentIssues(doc.uri.fsPath, doc.getText()).map((issue) => {
    const diagnostic = new vscode.Diagnostic(
      doc.lineAt(Math.min(issue.line, doc.lineCount) - 1).range,
      issue.effect === 'blocks' ? `Not sent: ${issue.message}` : issue.message,
      issue.effect === 'blocks'
        ? vscode.DiagnosticSeverity.Warning
        : vscode.DiagnosticSeverity.Information
    );
    diagnostic.source = 'restura';
    diagnostic.code = issue.kind;
    return diagnostic;
  });
}

function refresh(doc: vscode.TextDocument, collection: vscode.DiagnosticCollection): void {
  if (doc.uri.scheme === 'file' && isHttpFile(doc.uri.fsPath)) {
    collection.set(doc.uri, httpDiagnostics(doc));
    return;
  }
  if (doc.uri.scheme !== 'file' || !isYamlDoc(doc)) return;

  const issues = validateOcDocument(doc.uri.fsPath, doc.getText());
  if (issues.length === 0) {
    collection.delete(doc.uri);
    return;
  }

  const diagnostics = issues.map((issue) => {
    const lineNo = Math.min(issue.line, Math.max(0, doc.lineCount - 1));
    const textLine = doc.lineAt(lineNo);
    const range = new vscode.Range(
      lineNo,
      textLine.firstNonWhitespaceCharacterIndex,
      lineNo,
      textLine.range.end.character
    );
    const diag = new vscode.Diagnostic(
      range,
      `${issue.message} (at ${issue.pathLabel})`,
      vscode.DiagnosticSeverity.Error
    );
    diag.source = 'restura';
    return diag;
  });
  collection.set(doc.uri, diagnostics);
}

/**
 * Offering 1 — OpenCollection language support. Registers a DiagnosticCollection
 * driven by the per-request element schemas (`validateOcDocument`). Root
 * collection files are handled by the `yamlValidation` JSON-Schema contribution
 * in package.json, so they're skipped here.
 */
export function registerDiagnostics(context: vscode.ExtensionContext): void {
  const collection = vscode.languages.createDiagnosticCollection('restura');
  context.subscriptions.push(collection);

  const debounceTimers = new Map<string, NodeJS.Timeout>();
  // Without the timer's removal, an edit just before closing would bring the
  // diagnostics back for a file that is no longer open.
  const forget = (doc: vscode.TextDocument): void => {
    const key = doc.uri.toString();
    clearTimeout(debounceTimers.get(key));
    debounceTimers.delete(key);
    collection.delete(doc.uri);
  };
  const debouncedRefresh = (doc: vscode.TextDocument): void => {
    const key = doc.uri.toString();
    const existing = debounceTimers.get(key);
    if (existing) clearTimeout(existing);
    debounceTimers.set(
      key,
      setTimeout(() => {
        debounceTimers.delete(key);
        refresh(doc, collection);
      }, 300)
    );
  };

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => refresh(doc, collection)),
    vscode.workspace.onDidSaveTextDocument((doc) => refresh(doc, collection)),
    vscode.workspace.onDidChangeTextDocument((e) => debouncedRefresh(e.document)),
    vscode.workspace.onDidCloseTextDocument(forget),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('restura.httpFiles')) return;
      for (const doc of vscode.workspace.textDocuments) refresh(doc, collection);
    }),
    new vscode.Disposable(() => {
      for (const timer of debounceTimers.values()) clearTimeout(timer);
      debounceTimers.clear();
    })
  );

  // Validate already-open editors at activation.
  for (const doc of vscode.workspace.textDocuments) refresh(doc, collection);
}
