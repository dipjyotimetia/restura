import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import type { Environment } from '@/types';
import EnvironmentManager from '../EnvironmentManager';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

const realRemove = useEnvironmentStore.getState().removeEnvironment;

function seed(environments: Environment[], activeEnvironmentId: string | null = null) {
  useEnvironmentStore.setState({ environments, activeEnvironmentId });
}

function names() {
  return useEnvironmentStore.getState().environments.map((e) => e.name);
}

function rail() {
  return screen.getByRole('navigation', { name: 'Environments' });
}

function renderManager() {
  return render(<EnvironmentManager open onOpenChange={() => {}} />);
}

beforeEach(() => {
  toastMock.error.mockReset();
  useEnvironmentStore.setState({ removeEnvironment: realRemove });
  useGlobalsStore.setState({ vars: {} });
  seed([]);
});

describe('EnvironmentManager empty state', () => {
  it('creates an environment, opens it for renaming, selects it and activates it', async () => {
    const user = userEvent.setup();
    renderManager();
    expect(screen.getByRole('heading', { name: 'No environments yet' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New environment' }));
    expect(names()).toEqual(['New environment']);
    const nameInput = screen.getByRole('textbox', { name: 'Environment name' });
    expect(nameInput).toHaveFocus();
    await user.keyboard('Dev{Enter}');
    expect(names()).toEqual(['Dev']);
    expect(within(rail()).getByRole('button', { name: /^Dev/ })).toHaveAttribute(
      'aria-current',
      'true'
    );
    // Nothing was active, so the first environment made becomes the active one.
    const created = useEnvironmentStore.getState().environments[0];
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBe(created?.id);
  });

  it("activates the user's first environment over one that belongs to a collection", async () => {
    const user = userEvent.setup();
    useEnvironmentStore.setState({
      environments: [{ id: 'owned', name: 'Owned', collectionId: 'c1', variables: [] }],
      activeEnvironmentId: 'owned',
    });
    renderManager();
    await user.click(screen.getByRole('button', { name: 'New environment' }));
    const [, first] = useEnvironmentStore.getState().environments;
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBe(first?.id);

    await user.click(screen.getByRole('button', { name: 'New environment' }));
    expect(useEnvironmentStore.getState().environments).toHaveLength(3);
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBe(first?.id);
  });

  it('opens globals and the scope inspector from the empty state', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Edit globals' }));
    expect(screen.getByRole('button', { name: 'Add global' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^globals/i })).toHaveAttribute(
      'aria-current',
      'true'
    );
    // Nothing to activate while there are no environments.
    expect(screen.queryByRole('button', { name: /set as active/i })).toBeNull();

    await user.click(screen.getByRole('button', { name: /variables in scope/i }));
    expect(screen.getByText(/no variables in scope/i)).toBeInTheDocument();
  });
});

describe('EnvironmentManager selection sync', () => {
  it('opens the scope inspector straight from the empty state', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Variables in scope' }));
    expect(screen.getByText(/no variables in scope/i)).toBeInTheDocument();
  });

  it('selects the first environment once one appears, and none once all are gone', () => {
    renderManager();
    act(() => seed([{ id: 'late', name: 'Late', variables: [] }]));
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Late');
    act(() => seed([]));
    expect(screen.getByRole('heading', { name: 'No environments yet' })).toBeInTheDocument();
  });
});

describe('EnvironmentManager rail', () => {
  it('shows host hints, sub-environments and which environment is active', () => {
    seed(
      [
        {
          id: 'api',
          name: 'API',
          variables: [
            { id: 'v', key: 'baseUrl', value: 'https://api.example.com/v1', enabled: true },
          ],
        },
        {
          id: 'api-eu',
          name: 'API EU',
          parentId: 'api',
          variables: [
            { id: 'a', key: 'token', value: 'x', enabled: true, secret: true },
            { id: 'b', key: 'region', value: 'eu', enabled: true },
          ],
        },
        {
          id: 'one',
          name: 'One',
          variables: [{ id: 'c', key: 'flag', value: '1', enabled: true }],
        },
      ],
      'api'
    );
    renderManager();
    const rows = [
      within(rail()).getByRole('button', { name: /^API\s?api\.example\.com/ }),
      within(rail()).getByRole('button', { name: /^API EU/ }),
      within(rail()).getByRole('button', { name: /^One/ }),
    ];
    // Sub-environments render directly under their base.
    expect(rows.map((r) => r.textContent)).toEqual([
      'APIapi.example.comActive',
      'API EU (sub-environment)',
      'One',
    ]);
    // Initial selection is the active environment.
    expect(rows[0]).toHaveAttribute('aria-current', 'true');
    // The list says so once; there is nothing left to activate.
    expect(screen.getAllByText('Active')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Set as active' })).toBeNull();
  });

  it('selects rows by click and keyboard, and sets the selection active', async () => {
    const user = userEvent.setup();
    seed([
      { id: 'a', name: 'Alpha', variables: [] },
      { id: 'b', name: 'Beta', variables: [] },
    ]);
    renderManager();
    const beta = within(rail()).getByRole('button', { name: /^Beta/ });
    await user.click(beta);
    expect(beta).toHaveAttribute('aria-current', 'true');
    const alpha = within(rail()).getByRole('button', { name: /^Alpha/ });
    await user.click(alpha);
    expect(alpha).toHaveAttribute('aria-current', 'true');
    fireEvent.keyDown(beta, { key: 'x' });
    expect(alpha).toHaveAttribute('aria-current', 'true');

    await user.click(beta);
    await user.click(screen.getByRole('button', { name: /set as active/i }));
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBe('b');
    expect(within(beta).getByText('Active')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set as active' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Environment actions' })).toHaveFocus();
  });

  it('searches once there are four or more environments', async () => {
    const user = userEvent.setup();
    seed(
      ['Local', 'Staging', 'Prod', 'Perf'].map((name) => ({
        id: name.toLowerCase(),
        name,
        variables: [],
      }))
    );
    renderManager();
    const search = screen.getByRole('textbox', { name: 'Search environments' });
    await user.type(search, 'p');
    expect(within(rail()).queryByText('Local')).toBeNull();
    expect(within(rail()).getByText('Prod')).toBeInTheDocument();
    expect(within(rail()).getByText('Perf')).toBeInTheDocument();
    await user.type(search, 'zzz');
    expect(within(rail()).getByText('No matches')).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, '   ');
    expect(within(rail()).getByText('Local')).toBeInTheDocument();
  });

  it('keeps a matching sub-environment visible under its non-matching base', async () => {
    const user = userEvent.setup();
    seed([
      { id: 'local', name: 'Local', variables: [] },
      { id: 'staging', name: 'Staging', variables: [] },
      { id: 'eu', name: 'Europe', parentId: 'staging', variables: [] },
      { id: 'orphan', name: 'Europe orphan', parentId: 'gone', variables: [] },
    ]);
    renderManager();
    await user.type(screen.getByRole('textbox', { name: 'Search environments' }), 'europe');
    expect(within(rail()).queryByText('Local')).toBeNull();
    expect(within(rail()).getByText('Staging')).toBeInTheDocument();
    expect(within(rail()).getByText('Europe')).toBeInTheDocument();
    expect(within(rail()).getByText('Europe orphan')).toBeInTheDocument();
    expect(within(rail()).queryByText('No matches')).toBeNull();
  });

  it('hides search below four environments', () => {
    seed([{ id: 'a', name: 'Alpha', variables: [] }]);
    renderManager();
    expect(screen.queryByRole('textbox', { name: 'Search environments' })).toBeNull();
  });

  it('adds numbered environments and sub-environments of the selected base', async () => {
    const user = userEvent.setup();
    seed([{ id: 'base', name: 'Base', collectionId: 'col-1', variables: [] }]);
    renderManager();
    await user.click(screen.getByRole('button', { name: /new sub-environment/i }));
    const sub = useEnvironmentStore.getState().environments.find((e) => e.parentId === 'base');
    expect(sub).toMatchObject({ name: 'Base sub-environment', collectionId: 'col-1' });
    // A sub-environment is selected now, so the sub-env button is gone.
    expect(screen.queryByRole('button', { name: /new sub-environment/i })).toBeNull();

    await user.click(screen.getByRole('button', { name: /^new environment$/i }));
    expect(names()).toContain('Environment 3');
  });

  it('creates a sub-environment without a collection link when the base has none', async () => {
    const user = userEvent.setup();
    seed([
      {
        id: 'base',
        name: 'Base',
        variables: [{ id: 's', key: 'token', value: 'x', enabled: true, secret: true }],
      },
    ]);
    renderManager();
    await user.click(screen.getByRole('button', { name: /new sub-environment/i }));
    const sub = useEnvironmentStore.getState().environments.find((e) => e.parentId === 'base');
    expect(sub?.name).toBe('Base sub-environment');
    expect(sub).not.toHaveProperty('collectionId');
  });

  it('switches the detail pane to globals and scope and back', async () => {
    const user = userEvent.setup();
    seed([{ id: 'a', name: 'Alpha', variables: [] }]);
    renderManager();
    await user.click(screen.getByRole('button', { name: /^globals/i }));
    expect(screen.getByRole('button', { name: 'Add global' })).toBeInTheDocument();
    // The footer's "Set as active" only applies to the env view.
    expect(screen.queryByRole('button', { name: /set as active/i })).toBeNull();
    await user.click(screen.getByRole('button', { name: /variables in scope/i }));
    expect(screen.getByText(/no variables in scope/i)).toBeInTheDocument();
    await user.click(within(rail()).getByText('Alpha'));
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Alpha');
  });
});

describe('EnvironmentManager detail pane', () => {
  beforeEach(() => {
    seed([
      {
        id: 'a',
        name: 'Alpha',
        variables: [
          { id: 's1', key: 'k1', value: 'v', enabled: true, secret: true },
          { id: 's2', key: 'k2', value: 'v', enabled: true, secret: true },
        ],
      },
    ]);
  });

  it('says how secret variables are stored, only while there is one', () => {
    renderManager();
    expect(screen.getByText(/stored as plain text and scripts can read them/)).toBeInTheDocument();
    act(() => seed([{ id: 'a', name: 'Alpha', variables: [] }]));
    expect(screen.queryByText(/stored as plain text/)).toBeNull();
  });

  it('explains which variable wins behind the help button', async () => {
    renderManager();
    fireEvent.focus(screen.getByRole('button', { name: 'About Variables' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      /folder variable wins over a collection variable, then the active environment, then globals/
    );
  });

  it('asks about secrets in place before it exports them', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Environment actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export (Postman)' }));
    expect(
      await screen.findByRole('group', { name: 'The export of "Alpha" contains secrets' })
    ).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Export with secrets' })).toBeNull();
  });

  it.each([
    ['another environment is selected', /^Beta/],
    ['Globals is opened', 'Globals'],
  ])('drops the export question when %s', async (_case, target) => {
    const user = userEvent.setup();
    seed([
      {
        id: 'a',
        name: 'Alpha',
        variables: [{ id: 's1', key: 'k1', value: 'v', enabled: true, secret: true }],
      },
      { id: 'b', name: 'Beta', variables: [] },
    ]);
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Environment actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export (Postman)' }));
    expect(await screen.findByRole('button', { name: 'Export with secrets' })).toBeInTheDocument();
    await user.click(within(rail()).getByRole('button', { name: target }));
    expect(screen.queryByRole('button', { name: 'Export with secrets' })).toBeNull();
    await user.click(within(rail()).getByRole('button', { name: /^Alpha/ }));
    expect(screen.queryByRole('button', { name: 'Export with secrets' })).toBeNull();
  });

  it('drops the export question when the dialog closes', async () => {
    const user = userEvent.setup();
    const view = renderManager();
    await user.click(screen.getByRole('button', { name: 'Environment actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export (Postman)' }));
    expect(await screen.findByRole('button', { name: 'Export with secrets' })).toBeInTheDocument();
    view.rerender(<EnvironmentManager open={false} onOpenChange={() => {}} />);
    view.rerender(<EnvironmentManager open onOpenChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'Environment actions' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export with secrets' })).toBeNull();
  });

  it('drops the delete question when another environment is opened', async () => {
    const user = userEvent.setup();
    seed([
      { id: 'a', name: 'Alpha', variables: [] },
      { id: 'b', name: 'Beta', variables: [] },
    ]);
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Delete Beta' }));
    // It selects the environment it asks about.
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Beta');
    await user.click(within(rail()).getByRole('button', { name: /^Alpha/ }));
    await user.click(within(rail()).getByRole('button', { name: /^Beta/ }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(names()).toEqual(['Alpha', 'Beta']);
  });

  it('renames on Enter and on blur, ignores blank/unchanged names, and cancels on Escape', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByTitle('Click to rename'));
    let input = screen.getByRole('textbox', { name: 'Environment name' });
    await user.clear(input);
    await user.type(input, 'Gamma{Enter}');
    expect(names()).toEqual(['Gamma']);

    await user.click(screen.getByTitle('Click to rename'));
    input = screen.getByRole('textbox', { name: 'Environment name' });
    await user.clear(input);
    await user.type(input, 'Discarded{Escape}');
    expect(names()).toEqual(['Gamma']);
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Gamma');

    await user.click(screen.getByTitle('Click to rename'));
    input = screen.getByRole('textbox', { name: 'Environment name' });
    await user.clear(input);
    await user.type(input, '   ');
    fireEvent.blur(input);
    expect(names()).toEqual(['Gamma']);

    await user.click(screen.getByTitle('Click to rename'));
    input = screen.getByRole('textbox', { name: 'Environment name' });
    await user.clear(input);
    await user.type(input, 'Delta');
    fireEvent.blur(input);
    expect(names()).toEqual(['Delta']);
  });

  it('renames, duplicates and deletes from the actions menu', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Environment actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const box = await screen.findByRole('textbox', { name: 'Environment name' });
    expect(box).toHaveFocus();
    await user.keyboard('Beta{Enter}');
    expect(names()).toEqual(['Beta']);
    await user.click(screen.getByTitle('Click to rename'));
    await user.keyboard('Alpha{Enter}');

    await user.click(screen.getByRole('button', { name: 'Environment actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(names()).toEqual(['Alpha', 'Alpha (copy)']);
    const copy = useEnvironmentStore.getState().environments[1]!;
    expect(copy.variables.map((v) => v.id)).not.toContain('s1');
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Alpha (copy)');

    await user.click(screen.getByRole('button', { name: 'Environment actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('"Alpha (copy)"');
    await user.click(within(dialog).getByRole('button', { name: 'Delete environment' }));
    expect(names()).toEqual(['Alpha']);
    // Selection falls back to the remaining environment.
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Alpha');
  });

  it('cancelling the delete confirm keeps the environment', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Delete Alpha' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' })
    );
    expect(names()).toEqual(['Alpha']);
  });

  it('reports a store refusal at confirm time', async () => {
    const user = userEvent.setup();
    const refuse = vi.fn(() => false);
    useEnvironmentStore.setState({ removeEnvironment: refuse });
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Delete Alpha' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete environment' })
    );
    expect(refuse).toHaveBeenCalledWith('a');
    expect(toastMock.error).toHaveBeenCalledWith('Remove its sub-environments first.');
  });

  it('edits and deletes variables of the selected environment', async () => {
    const user = userEvent.setup();
    renderManager();
    const keys = screen.getAllByRole('textbox', { name: 'variable key' });
    await user.type(keys[0]!, 'X');
    expect(useEnvironmentStore.getState().environments[0]!.variables[0]!.key).toBe('k1X');
    await user.click(screen.getAllByRole('button', { name: 'Delete variable' })[1]!);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Delete variable',
      })
    );
    expect(useEnvironmentStore.getState().environments[0]!.variables.map((v) => v.id)).toEqual([
      's1',
    ]);
  });

  it('adds a variable to the selected environment', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(screen.getByRole('button', { name: /add variable/i }));
    const vars = useEnvironmentStore.getState().environments[0]!.variables;
    expect(vars).toHaveLength(3);
    expect(vars[2]).toMatchObject({ key: '', value: '', enabled: true });
  });
});

describe('EnvironmentManager list', () => {
  const env = (id: string, name: string): Environment => ({ id, name, variables: [] });

  it('keeps the search box while a search hides environments', async () => {
    const user = userEvent.setup();
    seed([env('1', 'Dev'), env('2', 'Test'), env('3', 'Stage'), env('4', 'Prod')]);
    renderManager();
    await user.type(screen.getByRole('textbox', { name: 'Search environments' }), 'prod');
    act(() => seed([env('1', 'Dev'), env('2', 'Test'), env('3', 'Stage')]));
    // Below the four that show the box, but the filter still hides all of them.
    await user.clear(screen.getByRole('textbox', { name: 'Search environments' }));
    expect(within(rail()).getByRole('button', { name: /^Dev/ })).toBeInTheDocument();
  });

  it('shows a new sub-environment even when Globals was open', async () => {
    const user = userEvent.setup();
    seed([env('1', 'Dev')]);
    renderManager();
    await user.click(within(rail()).getByRole('button', { name: /^Globals/ }));
    await user.click(screen.getByRole('button', { name: 'New sub-environment' }));
    expect(screen.getByTitle('Click to rename')).toHaveTextContent('Dev sub-environment');
  });
});
