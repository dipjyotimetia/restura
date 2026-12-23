import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import * as vscode from 'vscode';
import { infoName, ROOT_FILENAMES } from '../util/oc';
import { getResturaSettings } from '../util/settings';
import { resolveCliCommand } from '../workspace/cliResolver';
import { type ScannedRequest, scanCollection } from '../workspace/collectionScanner';
import { type CliRequestRunResult, formatAssertion, indexResults, resultKey } from './cliResult';
import { classifyOutcome } from './outcome';
import { selectRequests } from './selection';
import { runViaShell, ShellRunCancelled, ShellRunError } from './shellRunner';

interface RequestMeta {
  collectionDir: string;
  folderPath: string[];
  name: string;
  /** Position among the requests of this folder that share the name. */
  occurrence: number;
}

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
export function registerTestController(context: vscode.ExtensionContext): void {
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
    if (current !== discovery) return;
    meta.clear();
    for (const [id, entry] of found) meta.set(id, entry);
    controller.items.replace(roots);
  };

  controller.refreshHandler = discover;

  const runProfile = controller.createRunProfile(
    'Run',
    vscode.TestRunProfileKind.Run,
    (request, token) => runHandler(controller, meta, request, token),
    true
  );
  context.subscriptions.push(runProfile);

  context.subscriptions.push(
    vscode.commands.registerCommand('restura.refreshTests', () => discover())
  );

  // Re-discover when collection files change.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{yml,yaml}');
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
  request: vscode.TestRunRequest,
  token: vscode.CancellationToken
): Promise<void> {
  const run = controller.createTestRun(request);
  const leaves = gatherLeaves(request, controller, meta);
  // A save during the run rebuilds `meta`; keep what this run started with.
  const known = new Map(meta);

  // Group by collection so each collection runs once.
  const byCollection = new Map<string, vscode.TestItem[]>();
  for (const leaf of leaves) {
    const m = meta.get(leaf.id);
    if (!m) continue;
    const group = byCollection.get(m.collectionDir) ?? [];
    group.push(leaf);
    byCollection.set(m.collectionDir, group);
  }

  for (const leaf of leaves) run.enqueued(leaf);

  const abort = new AbortController();
  token.onCancellationRequested(() => abort.abort());

  try {
    for (const [collectionDir, groupLeaves] of byCollection) {
      if (token.isCancellationRequested) break;

      const { allowLocalhost, allowPrivateIPs, envFile } = getResturaSettings(collectionDir);
      const all = [...known.values()].filter((m) => m.collectionDir === collectionDir);
      const selected = groupLeaves.flatMap((l) => known.get(l.id) ?? []);
      const selection = selected.length < all.length ? selectRequests(selected, all) : {};

      for (const leaf of groupLeaves) run.started(leaf);

      let results: Map<string, CliRequestRunResult[]>;
      try {
        const result = await runViaShell({
          cliCommand: resolveCliCommand(collectionDir),
          collectionDir,
          allowLocalhost,
          allowPrivateIPs,
          ...selection,
          ...(envFile ? { envFile } : {}),
          signal: abort.signal,
        });
        results = indexResults(result.requests);
      } catch (err) {
        // A user cancellation aborts the CLI mid-flight; surface that as skipped
        // (unresolved) rather than a red error.
        if (err instanceof ShellRunCancelled || token.isCancellationRequested) {
          for (const leaf of groupLeaves) run.skipped(leaf);
          continue;
        }
        const message = err instanceof ShellRunError ? err.message : String(err);
        for (const leaf of groupLeaves) run.errored(leaf, new vscode.TestMessage(message));
        continue;
      }

      for (const leaf of groupLeaves) {
        const m = known.get(leaf.id);
        const r = m && results.get(resultKey(m.folderPath, m.name))?.[m.occurrence];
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
