import * as vscode from 'vscode';
import { type EnvironmentNames, listEnvironments } from './environments';

/** The environment picked for each collection, for Send and for tests. Kept with the workspace. */
export class EnvironmentChoice {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly state: vscode.Memento;

  constructor(state: vscode.Memento) {
    this.state = state;
  }

  private key(root: string): string {
    return `restura.environment:${root}`;
  }

  /** The picked environment, while the collection still has it. */
  picked(root: string, { names } = listEnvironments(root)): string | undefined {
    const picked = this.state.get<string>(this.key(root));
    return picked !== undefined && names.includes(picked) ? picked : undefined;
  }

  /** The one that applies: the picked one, or the one that does without a pick. */
  current(root: string, environments: EnvironmentNames = listEnvironments(root)) {
    return this.picked(root, environments) ?? environments.fallback;
  }

  async pick(root: string): Promise<void> {
    const environments = listEnvironments(root);
    if (environments.names.length === 0) {
      void vscode.window.showInformationMessage('Restura: this collection has no environments.');
      return;
    }
    const current = this.current(root, environments);
    const mark = (name: string | undefined) => (name === current ? { description: 'current' } : {});
    const items: Array<vscode.QuickPickItem & { name?: string }> = environments.names.map(
      (name) => ({ label: name, name, ...mark(name) })
    );
    // With a fallback, not picking one means that one.
    if (environments.fallback === undefined) {
      items.unshift({ label: '$(circle-slash) No environment', ...mark(undefined) });
    }
    const chosen = await vscode.window.showQuickPick(items, {
      title: 'Environment for Send and Run test',
    });
    if (!chosen) return;
    await this.state.update(this.key(root), chosen.name);
    this.changed.fire();
  }
}
