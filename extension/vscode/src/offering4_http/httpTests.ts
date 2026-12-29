import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { CliRequestRunResult } from '../offering2_test/cliResult';
import { runViaShell } from '../offering2_test/shellRunner';
import { getHttpFilesSetting } from '../util/settings';
import { readHttpDocument } from './httpDocument';
import type { HttpFiles } from './httpFiles';

/** A `.http` request in the Test Explorer. */
export interface HttpTestMeta {
  httpFile: string;
  /** Position in the file. Names can repeat, and lines move. */
  index: number;
}

/** One item for each file, one child for each request in it. */
export async function discoverHttpTests(
  controller: vscode.TestController
): Promise<Array<{ item: vscode.TestItem; tests: Map<string, HttpTestMeta> }>> {
  const uris = await vscode.workspace.findFiles('**/*.{http,rest}', '**/node_modules/**');
  const found = await Promise.all(
    uris.map(async (uri) => {
      const path = uri.fsPath;
      if (getHttpFilesSetting(path) === 'off') return [];
      const text = await readFile(path, 'utf8').catch(() => '');
      const { plans } = readHttpDocument(path, text);
      if (plans.length === 0) return [];
      const item = controller.createTestItem(path, vscode.workspace.asRelativePath(uri), uri);
      const tests = new Map<string, HttpTestMeta>();
      plans.forEach((plan, index) => {
        const child = controller.createTestItem(`${path}#${index}`, plan.name, uri);
        child.range = new vscode.Range(plan.lines.request - 1, 0, plan.lines.request - 1, 0);
        child.sortText = String(index).padStart(6, '0');
        item.children.add(child);
        tests.set(child.id, { httpFile: path, index });
      });
      return [{ item, tests }];
    })
  );
  return found.flat();
}

/**
 * Runs requests of one file. The answer is by position: dependencies and scripts change
 * the order of the results. Undefined when the user did not let the file read a name.
 */
export async function runHttpTests(
  files: HttpFiles,
  path: string,
  indexes: readonly number[],
  signal: AbortSignal
): Promise<Map<number, CliRequestRunResult> | undefined> {
  const open = vscode.workspace.textDocuments.find((doc) => doc.uri.fsPath === path);
  if (open?.isDirty) await open.save();
  const { plans } = readHttpDocument(path, await readFile(path, 'utf8'));
  const chosen = indexes.flatMap((index) => plans[index] ?? []);
  const options = await files.runOptions(path, chosen);
  if (!options) return undefined;
  const { requests } = await runViaShell({ ...options, signal });
  const byLine = new Map(requests.map((result) => [result.line, result]));
  return new Map(
    plans.flatMap((plan, index) => {
      const result = byLine.get(plan.lines.request);
      return result ? [[index, result] as const] : [];
    })
  );
}
