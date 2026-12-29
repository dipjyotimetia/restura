import * as assert from 'node:assert';
import * as vscode from 'vscode';

const EXT_ID = 'dipjyotimetia.restura-vscode';

async function waitFor(predicate, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

suite('Restura extension', () => {
  test('activates and registers its commands', async () => {
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, 'extension is installed');
    await ext.activate();
    const cmds = await vscode.commands.getCommands(true);
    for (const id of [
      'restura.sendRequest',
      'restura.selectEnvironment',
      'restura.runRequestAsTest',
      'restura.refreshTests',
    ]) {
      assert.ok(cmds.includes(id), `command ${id} registered`);
    }
  });

  test('produces a schema diagnostic for an invalid request file', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'workspace folder open');
    const uri = vscode.Uri.joinPath(folder.uri, 'broken-request.yaml');
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);

    const hasDiag = await waitFor(() => vscode.languages.getDiagnostics(uri).length > 0);
    assert.ok(hasDiag, 'broken-request.yaml has at least one diagnostic');
    const diags = vscode.languages.getDiagnostics(uri);
    assert.ok(
      diags.some((d) => d.source === 'restura'),
      'diagnostic is from restura'
    );
  });

  test('does not flag a valid request file', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const uri = vscode.Uri.joinPath(folder.uri, 'get-anything.yaml');
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    // Give the debounced validator a moment, then assert no restura diagnostics.
    await new Promise((r) => setTimeout(r, 800));
    const diags = vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'restura');
    assert.strictEqual(diags.length, 0, 'valid file has no restura diagnostics');
  });

  test('shows Send and Run test above each request of a .http file, saved or not', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const uri = vscode.Uri.joinPath(folder.uri, 'requests.http');
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc);
    const lenses = async () => {
      /** @type {import('vscode').CodeLens[]} */
      const found = await vscode.commands.executeCommand(
        'vscode.executeCodeLensProvider',
        uri,
        100
      );
      return found.map(
        ({ range, command }) =>
          `${range.start.line + 1} ${command?.title.replace(/^\$\(.*?\) /, '')}`
      );
    };
    assert.deepStrictEqual(await lenses(), [
      '1 No environment',
      ...[5, 8, 14].flatMap((line) => [`${line} Send`, `${line} Run test`]),
    ]);

    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'GET {{host}}/new\n###\n'));
    assert.deepStrictEqual((await lenses()).slice(1, 3), ['1 Send', '1 Run test']);
    await vscode.commands.executeCommand('undo');

    await vscode.workspace
      .getConfiguration('restura', uri)
      .update('httpFiles', 'off', vscode.ConfigurationTarget.Global);
    assert.deepStrictEqual(await lenses(), []);
    await vscode.workspace
      .getConfiguration('restura', uri)
      .update('httpFiles', undefined, vscode.ConfigurationTarget.Global);
  });

  test('lists what a .http file has that is not sent or left out', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const uri = vscode.Uri.joinPath(folder.uri, 'requests.http');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    const ours = () => vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'restura');
    await waitFor(() => ours().length === 2);
    assert.deepStrictEqual(
      ours().map((d) => [d.range.start.line + 1, d.severity]),
      [
        [11, vscode.DiagnosticSeverity.Information],
        [14, vscode.DiagnosticSeverity.Warning],
      ]
    );
  });
});
