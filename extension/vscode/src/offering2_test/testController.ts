import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import * as vscode from 'vscode';
import type { HttpFiles } from '../offering4_http/httpFiles';
import { discoverHttpTests, type HttpTestMeta, runHttpTests } from '../offering4_http/httpTests';
import { infoName, ROOT_FILENAMES } from '../util/oc';
import { getResturaSettings } from '../util/settings';
import { resolveCliCommand } from '../workspace/cliResolver';
import { type ScannedRequest, scanCollection } from '../workspace/collectionScanner';
import type { EnvironmentChoice } from '../workspace/environmentChoice';
import { type CliRequestRunResult, formatAssertion, indexResults, resultKey } from './cliResult';
import { classifyOutcome } from './outcome';
import { selectRequests } from './selection';
import { runViaShell, ShellRunCancelled, ShellRunError } from './shellRunner';

interface CollectionTestMeta {
  collectionDir: string;
  folderPath: string[];
  name: string;
  /** Position among the requests of this folder that share the name. */
  occurrence: number;
}

type RequestMeta = CollectionTestMeta | HttpTestMeta;

const DELIM = '::';

async function collectionLabel(rootDir: string): Promise<string> {
  for (const f of ROOT_FILENAMES) {
    try {
      const name = infoName(
        load(await readFile(join(rootDir, f), 'utf8'), { schema: JSON_SCHEMA })
      );
      if (name) return name;
    } catch {
      // try next / fall through
    }
  }
  return basename(rootDir);
}

/**
 * Offering 2a — Test Explorer backed by the `restura` CLI (shell-out). Builds
 * the tree from a filesystem scan (so requests show without executing) and
 * attaches results by `folderPath + name`, which matches the CLI's
 * `LoadedRequest` shape.
 */
export function registerTestController(
  context: vscode.ExtensionContext,
  httpFiles: HttpFiles,
  environment: EnvironmentChoice
): void {
  const controller = vscode.tests.createTestController('restura', 'Restura Collections');
  context.subscriptions.push(controller);

  const meta = new Map<string, RequestMeta>();
  let discovery = 0;

  const discover = async (): Promise<void> => {
    // A later discovery supersedes this one; the tree is swapped in one step, so
    // two of them can't interleave and a run never sees a half-built tree.
    const current = ++discovery;
    const found = new Map<string, RequestMeta>();
    const roots: vscode.TestItem[] = [];
    const rootFiles = await vscode.workspace.findFiles('**/opencollection.{yml,yaml}');
    const seen = new Set<string>();
    for (const rootUri of rootFiles) {
      const collectionDir = dirname(rootUri.fsPath);
      if (seen.has(collectionDir)) continue;
      seen.add(collectionDir);

      const requests = await scanCollection(collectionDir);
      if (requests.length === 0) continue;

      const label = await collectionLabel(collectionDir);
      const rootItem = controller.createTestItem(collectionDir, label, rootUri);
      roots.push(rootItem);
      const names = new Map<string, number>();
      for (const req of requests) {
        const key = resultKey(req.folderPath, req.name);
        const occurrence = names.get(key) ?? 0;
        names.set(key, occurrence + 1);
        addRequest(controller, rootItem, collectionDir, req);
        found.set(req.filePath, {
          collectionDir,
          folderPath: req.folderPath,
          name: req.name,
          occurrence,
        });
      }
    }
    for (const { item, tests } of await discoverHttpTests(controller)) {
      roots.push(item);
      for (const [id, entry] of tests) found.set(id, entry);
    }
    if (current !== discovery) return;
    meta.clear();
    for (const [id, entry] of found) meta.set(id, entry);
    controller.items.replace(roots);
  };

  controller.refreshHandler = discover;

  const runProfile = controller.createRunProfile(
    'Run',
    vscode.TestRunProfileKind.Run,
    (request, token) => runHandler(controller, meta, httpFiles, environment, request, token),
    true
  );
  context.subscriptions.push(runProfile);

  context.subscriptions.push(
    vscode.commands.registerCommand('restura.refreshTests', () => discover())
  );

  // Re-discover when collection files change.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{yml,yaml,http,rest}');
  let debounce: NodeJS.Timeout | undefined;
  const scheduleDiscover = (): void => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void discover(), 500);
  };
  watcher.onDidCreate(scheduleDiscover);
  watcher.onDidDelete(scheduleDiscover);
  watcher.onDidChange(scheduleDiscover);
  context.subscriptions.push(watcher, { dispose: () => clearTimeout(debounce) });

  void discover();
}

function addRequest(
  controller: vscode.TestController,
  rootItem: vscode.TestItem,
  collectionDir: string,
  req: ScannedRequest
): void {
  let parent = rootItem;
  const partial: string[] = [];
  for (const folder of req.folderPath) {
    partial.push(folder);
    const folderId = `${collectionDir}${DELIM}folder${DELIM}${partial.join('/')}`;
    let folderItem = parent.children.get(folderId);
    if (!folderItem) {
      folderItem = controller.createTestItem(folderId, folder);
      parent.children.add(folderItem);
    }
    parent = folderItem;
  }
  // By file, not by name: two requests of a folder may share a name.
  const item = controller.createTestItem(req.filePath, req.name, vscode.Uri.file(req.filePath));
  parent.children.add(item);
}

/** Gather the leaf TestItems implied by a run request (expanding folders). */
function gatherLeaves(
  request: vscode.TestRunRequest,
  controller: vscode.TestController,
  meta: Map<string, RequestMeta>
): vscode.TestItem[] {
  const excluded = new Set(request.exclude?.map((i) => i.id));
  const leaves: vscode.TestItem[] = [];
  const visit = (item: vscode.TestItem): void => {
    if (excluded.has(item.id)) return;
    if (meta.has(item.id)) {
      leaves.push(item);
      return;
    }
    item.children.forEach(visit);
  };
  if (request.include) {
    for (const item of request.include) visit(item);
  } else {
    controller.items.forEach(visit);
  }
  return leaves;
}

async function runHandler(
  controller: vscode.TestController,
  meta: Map<string, RequestMeta>,
  httpFiles: HttpFiles,
  environment: EnvironmentChoice,
  request: vscode.TestRunRequest,
  token: vscode.CancellationToken
): Promise<void> {
  const run = controller.createTestRun(request);
  const leaves = gatherLeaves(request, controller, meta);
  // A save during the run rebuilds `meta`; keep what this run started with.
  const known = new Map(meta);

  // Group by collection so each collection runs once.
  const byCollection = new Map<string, vscode.TestItem[]>();
  const byHttpFile = new Map<string, Array<{ leaf: vscode.TestItem; index: number }>>();
  for (const leaf of leaves) {
    const m = meta.get(leaf.id);
    if (!m) continue;
    if ('httpFile' in m) {
      const group = byHttpFile.get(m.httpFile) ?? [];
      group.push({ leaf, index: m.index });
      byHttpFile.set(m.httpFile, group);
      continue;
    }
    const group = byCollection.get(m.collectionDir) ?? [];
    group.push(leaf);
    byCollection.set(m.collectionDir, group);
  }

  for (const leaf of leaves) run.enqueued(leaf);

  const abort = new AbortController();
  token.onCancellationRequested(() => abort.abort());

  /** Undefined when it did not run; the leaves then show why. */
  const attempt = async <T>(
    group: readonly vscode.TestItem[],
    start: () => Promise<T | undefined>
  ): Promise<T | undefined> => {
    for (const leaf of group) run.started(leaf);
    try {
      const result = await start();
      if (result === undefined) for (const leaf of group) run.skipped(leaf);
      return result;
    } catch (err) {
      // A user cancellation aborts the CLI mid-flight; surface that as skipped
      // (unresolved) rather than a red error.
      const cancelled = err instanceof ShellRunCancelled || token.isCancellationRequested;
      const message = err instanceof ShellRunError ? err.message : String(err);
      for (const leaf of group) {
        if (cancelled) run.skipped(leaf);
        else run.errored(leaf, new vscode.TestMessage(message));
      }
      return undefined;
    }
  };

  try {
    for (const [path, group] of byHttpFile) {
      if (token.isCancellationRequested) break;
      const results = await attempt(
        group.map(({ leaf }) => leaf),
        () =>
          runHttpTests(
            httpFiles,
            path,
            group.map(({ index }) => index),
            abort.signal
          )
      );
      if (!results) continue;
      for (const { leaf, index } of group) {
        const result = results.get(index);
        if (result) applyResult(run, leaf, result);
        else run.skipped(leaf);
      }
    }

    for (const [collectionDir, groupLeaves] of byCollection) {
      if (token.isCancellationRequested) break;

      const { allowLocalhost, allowPrivateIPs, envFile } = getResturaSettings(collectionDir);
      const envName = environment.picked(collectionDir);
      const inCollection = (m: RequestMeta | undefined) =>
        m && 'collectionDir' in m && m.collectionDir === collectionDir ? [m] : [];
      const all = [...known.values()].flatMap(inCollection);
      const selected = groupLeaves.flatMap((l) => inCollection(known.get(l.id)));
      const selection = selected.length < all.length ? selectRequests(selected, all) : {};

      const results = await attempt(groupLeaves, async () => {
        const result = await runViaShell({
          cliCommand: resolveCliCommand(collectionDir),
          collectionDir,
          allowLocalhost,
          allowPrivateIPs,
          ...selection,
          ...(envFile ? { envFile } : {}),
          ...(envName === undefined ? {} : { envName }),
          signal: abort.signal,
        });
        return indexResults(result.requests);
      });
      if (!results) continue;

      for (const leaf of groupLeaves) {
        const m = known.get(leaf.id);
        const r = m && 'name' in m && results.get(resultKey(m.folderPath, m.name))?.[m.occurrence];
        if (!r) {
          run.skipped(leaf);
          continue;
        }
        applyResult(run, leaf, r);
      }
    }
  } finally {
    run.end();
  }
}

function applyResult(run: vscode.TestRun, leaf: vscode.TestItem, r: CliRequestRunResult): void {
  if (r.assertions && r.assertions.length > 0) {
    const lines = r.assertions.map(formatAssertion);
    run.appendOutput(`${leaf.label}\r\n${lines.join('\r\n')}\r\n`);
  }

  const outcome = classifyOutcome(r);
  switch (outcome.kind) {
    case 'passed':
      run.passed(leaf, outcome.durationMs);
      return;
    case 'errored':
      run.errored(leaf, new vscode.TestMessage(outcome.message), outcome.durationMs);
      return;
    case 'failed':
      run.failed(leaf, new vscode.TestMessage(outcome.message), outcome.durationMs);
      return;
  }
}
