import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AuthConfig, Collection, CollectionItem } from '@/types';

const mocks = vi.hoisted(() => ({
  updateCollection: vi.fn(),
  updateCollectionItem: vi.fn(),
  loadContractSpec: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
vi.mock('@/store/useCollectionStore', () => {
  const state = {
    collections: [],
    updateCollection: mocks.updateCollection,
    updateCollectionItem: mocks.updateCollectionItem,
  };
  return {
    useCollectionStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});
vi.mock('@/features/contracts/lib/specLoader', () => ({
  loadContractSpec: mocks.loadContractSpec,
}));
vi.mock('@/components/shared/MarkdownPreview', () => ({
  default: ({ source }: { source: string }) => <div data-testid="md-preview">{source}</div>,
}));
// The real scripts editor is heavy (Monaco); this stand-in exposes the current
// draft and a way to change it.
vi.mock('@/features/scripts/components/ScriptsEditor', () => ({
  default: (props: {
    preRequestScript: string;
    testScript: string;
    onPreRequestScriptChange: (v: string) => void;
    onTestScriptChange: (v: string) => void;
  }) => (
    <div>
      <textarea
        aria-label="Pre-request script"
        value={props.preRequestScript}
        onChange={(e) => props.onPreRequestScriptChange(e.target.value)}
      />
      <textarea
        aria-label="Test script"
        value={props.testScript}
        onChange={(e) => props.onTestScriptChange(e.target.value)}
      />
    </div>
  ),
}));
vi.mock('@/components/ui/select', async () => {
  const React = await import('react');
  const SelectContext = React.createContext<(value: string) => void>(() => {});
  return {
    Select: ({
      children,
      onValueChange,
    }: {
      children: React.ReactNode;
      onValueChange: (value: string) => void;
    }) => React.createElement(SelectContext.Provider, { value: onValueChange }, children),
    SelectContent: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => {
      const onValueChange = React.useContext(SelectContext);
      return React.createElement(
        'button',
        { type: 'button', role: 'option', onClick: () => onValueChange(value) },
        children
      );
    },
    SelectTrigger: ({ children, ...props }: React.ComponentProps<'button'>) =>
      React.createElement('button', { type: 'button', role: 'combobox', ...props }, children),
    SelectValue: () => null,
  };
});

import { CollectionSettingsDialog, type SettingsTarget } from '../CollectionSettingsDialog';

const collection: Collection = { id: 'c1', name: 'Shop', items: [], description: 'Old' };

const folder = (overrides: Partial<CollectionItem> = {}): CollectionItem =>
  ({ id: 'f1', name: 'Orders', type: 'folder', items: [], ...overrides }) as CollectionItem;

function renderDialog(target: SettingsTarget | null, onClose = vi.fn()) {
  const utils = render(<CollectionSettingsDialog target={target} onClose={onClose} />);
  return { ...utils, onClose };
}

const user = () => userEvent.setup();

/** Opens the help beside the tabs and returns its text. */
async function help(u: ReturnType<typeof user>, about: string): Promise<HTMLElement> {
  await u.click(screen.getByRole('button', { name: `About ${about}` }));
  return screen.findByRole('tooltip');
}

const pressedAuthType = () =>
  within(screen.getByRole('group', { name: 'Authentication type' }))
    .queryAllByRole('button', { pressed: true })
    .map((button) => button.textContent);

describe('CollectionSettingsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing without a target', () => {
    const { container } = renderDialog(null);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes straight away when nothing was edited', async () => {
    const { onClose } = renderDialog({ scope: 'collection', collection });
    await user().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks before discarding edited drafts on Cancel', async () => {
    const u = user();
    const { onClose } = renderDialog({ scope: 'collection', collection });
    await u.click(screen.getByRole('tab', { name: 'Docs' }));
    await u.type(screen.getByLabelText('Description (Markdown)'), ' more');
    await u.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.getByText('Discard your changes to the collection settings?')
    ).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog and drafts when the discard prompt is cancelled', async () => {
    const u = user();
    const { onClose } = renderDialog({ scope: 'collection', collection });
    await u.click(screen.getByRole('button', { name: 'Bearer' }));
    // Escape on the main dialog goes through onOpenChange(false) → requestClose.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(
      await screen.findByText('Discard your changes to the collection settings?')
    ).toBeInTheDocument();

    // Asked inside the dialog, which stays open around it.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Keep editing' }));

    await waitFor(() =>
      expect(
        screen.queryByText('Discard your changes to the collection settings?')
      ).not.toBeInTheDocument()
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(pressedAuthType()).toEqual(['Bearer']);
  });

  it('is not dirty again once an edit is reverted', async () => {
    const u = user();
    const { onClose } = renderDialog({ scope: 'collection', collection });
    await u.click(screen.getByRole('button', { name: 'Bearer' }));
    await u.click(screen.getByRole('button', { name: 'No Auth' }));
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('auth type', () => {
    it('lets a collection choose a type, fill it in and remove it again', async () => {
      const u = user();
      renderDialog({ scope: 'collection', collection });
      expect(pressedAuthType()).toEqual(['No Auth']);
      await u.click(screen.getByRole('button', { name: 'Bearer' }));
      await u.type(screen.getByLabelText('Token'), 'abc');
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.updateCollection.mock.calls[0]?.[1].auth).toEqual({
        type: 'bearer',
        bearer: { token: { kind: 'inline', value: 'abc' } },
      });

      await u.click(screen.getByRole('button', { name: 'No Auth' }));
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.updateCollection.mock.calls[1]?.[1].auth).toBeUndefined();
    });

    const openFolder = (extra: Partial<CollectionItem>) =>
      renderDialog({ scope: 'folder', collectionId: 'c1', item: folder(extra) });
    const savedAuth = async (u: ReturnType<typeof user>) => {
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      return mocks.updateCollectionItem.mock.calls.at(-1)?.[2].auth;
    };

    it('offers a folder the same types, and inheriting next to sending none', async () => {
      const u = user();
      openFolder({ auth: { type: 'basic', basic: { username: 'u', password: 'p' } } });
      expect(pressedAuthType()).toEqual(['Basic']);
      await u.click(screen.getByRole('button', { name: 'Inherit from parent' }));
      expect(await savedAuth(u)).toBeUndefined();
      await u.click(screen.getByRole('button', { name: 'No Auth' }));
      expect(pressedAuthType()).toEqual(['No Auth']);
      expect(await savedAuth(u)).toMatchObject({ type: 'none', inherit: false });
    });

    it('shows an imported "No Auth" and lets the folder inherit again', async () => {
      const u = user();
      openFolder({ _postman: { noauth: true } } as Partial<CollectionItem>);
      expect(pressedAuthType()).toEqual(['No Auth']);
      await u.click(screen.getByRole('button', { name: 'Inherit from parent' }));
      expect(pressedAuthType()).toEqual(['Inherit from parent']);
      // Said outright: without it the stored folder would look unchanged.
      expect(await savedAuth(u)).toEqual({ type: 'none', inherit: true });
    });

    it('names an imported auth it does not support until something else is chosen', async () => {
      const u = user();
      const hawk = { _postman: { auth: { type: 'hawk' } } };
      openFolder(hawk as Partial<CollectionItem>);
      expect(pressedAuthType()).toEqual([]);
      expect(screen.getByRole('alert')).toHaveTextContent(/does not support .* “hawk”/);
      // Saving something else leaves the imported auth alone.
      expect(await savedAuth(u)).toBeUndefined();
      await u.click(screen.getByRole('button', { name: 'Inherit from parent' }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(pressedAuthType()).toEqual(['Inherit from parent']);
      expect(await savedAuth(u)).toEqual({ type: 'none', inherit: true });
    });

    it('lets a collection drop an imported auth it does not support', async () => {
      const u = user();
      const hawk = { ...collection, _postman: { auth: { type: 'hawk' } } } as Collection;
      renderDialog({ scope: 'collection', collection: hawk });
      expect(pressedAuthType()).toEqual([]);
      expect(screen.queryByRole('button', { name: /Inherit/ })).not.toBeInTheDocument();
      await u.click(screen.getByRole('button', { name: 'No Auth' }));
      expect(pressedAuthType()).toEqual(['No Auth']);
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.updateCollection.mock.calls[0]?.[1].auth).toEqual({
        type: 'none',
        inherit: false,
      });
    });
  });

  describe('collection scope', () => {
    it('shows all five tabs with collection-specific copy', async () => {
      const u = user();
      renderDialog({ scope: 'collection', collection });
      expect(
        screen.getByRole('dialog', { name: 'Collection settings for Shop' })
      ).toBeInTheDocument();
      expect(await help(u, 'collection auth')).toHaveTextContent(
        /every request in this collection that has no auth of its own/
      );
      for (const tab of ['Auth', 'Variables', 'Scripts', 'Docs', 'Contract']) {
        expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
      }
      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      const variablesHelp = await help(u, 'collection variables');
      expect(variablesHelp).toHaveTextContent(/override environment and global variables/);
      expect(variablesHelp).toHaveTextContent(/Mark a variable local/);
      await u.click(screen.getByRole('tab', { name: 'Scripts' }));
      expect(await help(u, 'collection scripts')).toHaveTextContent(
        /before the scripts of its folder and the request itself/
      );
      await u.click(screen.getByRole('tab', { name: 'Docs' }));
      expect(screen.queryByRole('button', { name: /^About/ })).not.toBeInTheDocument();
      expect(screen.queryByText('Move contract to collection')).not.toBeInTheDocument();
    });

    it('seeds drafts from the stored collection and saves them back unchanged', async () => {
      const u = user();
      const seeded: Collection = {
        ...collection,
        auth: { type: 'bearer', bearer: { token: 'x' } } as AuthConfig,
        preRequestScript: 'pre()',
        testScript: 'test()',
        variables: [{ id: 'v1', key: 'host', value: 'h', enabled: true }],
        contractSpec: { kind: 'openapi', source: 'url', url: 'https://s/openapi.yaml' },
      };
      mocks.loadContractSpec.mockResolvedValue({ ok: true });
      const { onClose } = renderDialog({ scope: 'collection', collection: seeded });

      expect(pressedAuthType()).toEqual(['Bearer']);
      await u.click(screen.getByRole('tab', { name: 'Scripts' }));
      expect(screen.getByLabelText('Pre-request script')).toHaveValue('pre()');
      await u.click(screen.getByRole('tab', { name: 'Contract' }));
      expect(screen.getByLabelText('OpenAPI spec URL')).toHaveValue('https://s/openapi.yaml');

      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(mocks.loadContractSpec).toHaveBeenCalledWith(seeded.contractSpec);
      expect(mocks.updateCollection).toHaveBeenCalledWith('c1', {
        auth: seeded.auth,
        preRequestScript: 'pre()',
        testScript: 'test()',
        contractSpec: seeded.contractSpec,
        variables: seeded.variables,
        description: 'Old',
      });
    });

    it('stores empty fields as undefined so they never mask inherited values', async () => {
      const u = user();
      const { onClose } = renderDialog({
        scope: 'collection',
        collection: { id: 'c2', name: 'Bare', items: [] },
      });
      await u.click(screen.getByRole('tab', { name: 'Scripts' }));
      await u.type(screen.getByLabelText('Pre-request script'), '   ');
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      expect(mocks.loadContractSpec).not.toHaveBeenCalled();
      expect(mocks.updateCollection).toHaveBeenCalledWith('c2', {
        auth: undefined,
        preRequestScript: undefined,
        testScript: undefined,
        contractSpec: undefined,
        variables: undefined,
        description: undefined,
      });
      expect(onClose).toHaveBeenCalled();
    });

    it('writes edited auth, scripts, variables and docs to the store', async () => {
      const u = user();
      const { onClose } = renderDialog({ scope: 'collection', collection });

      await u.click(screen.getByRole('button', { name: 'Bearer' }));

      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      await u.click(screen.getByRole('button', { name: /Add variable/ }));
      await u.type(screen.getByLabelText('variable key'), ' base ');
      await u.type(screen.getByLabelText('variable value'), 'https://api');
      await u.click(screen.getByRole('button', { name: 'Keep local (exclude from export)' }));

      await u.click(screen.getByRole('tab', { name: 'Scripts' }));
      await u.type(screen.getByLabelText('Test script'), 'ok()');

      await u.click(screen.getByRole('tab', { name: 'Docs' }));
      const docs = screen.getByLabelText('Description (Markdown)');
      await u.clear(docs);
      await u.type(docs, '# Shop API');

      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      expect(mocks.updateCollection).toHaveBeenCalledTimes(1);
      const [id, updates] = mocks.updateCollection.mock.calls[0] ?? [];
      expect(id).toBe('c1');
      expect(updates).toMatchObject({
        auth: { type: 'bearer' },
        preRequestScript: undefined,
        testScript: 'ok()',
        description: '# Shop API',
        contractSpec: undefined,
      });
      expect(updates.variables).toEqual([
        expect.objectContaining({ key: 'base', value: 'https://api', private: true }),
      ]);
      expect(onClose).toHaveBeenCalled();
    });

    it('deletes a variable draft', async () => {
      const u = user();
      renderDialog({
        scope: 'collection',
        collection: {
          ...collection,
          variables: [{ id: 'v1', key: 'host', value: 'h', enabled: true }],
        },
      });
      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      await u.click(screen.getByRole('button', { name: 'Delete variable' }));
      await u.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete variable' })
      );
      await waitFor(() => expect(screen.queryByLabelText('variable key')).not.toBeInTheDocument());
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.updateCollection).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ variables: undefined })
      );
    });

    it('rejects unnamed variables', async () => {
      const u = user();
      const { onClose } = renderDialog({ scope: 'collection', collection });
      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      await u.click(screen.getByRole('button', { name: /Add variable/ }));
      await u.type(screen.getByLabelText('variable key'), '  ');
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      expect(mocks.toastError).toHaveBeenCalledWith('Collection variables must have a name');
      expect(mocks.updateCollection).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('rejects duplicate variable names after trimming', async () => {
      const u = user();
      renderDialog({
        scope: 'collection',
        collection: {
          ...collection,
          variables: [
            { id: 'v1', key: 'host', value: 'a', enabled: true },
            { id: 'v2', key: ' host ', value: 'b', enabled: true },
          ],
        },
      });
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.toastError).toHaveBeenCalledWith('Collection variable names must be unique');
      expect(mocks.updateCollection).not.toHaveBeenCalled();
    });

    it('toggles the docs tab between write and preview', async () => {
      const u = user();
      renderDialog({ scope: 'collection', collection: { ...collection, description: '# Hi' } });
      await u.click(screen.getByRole('tab', { name: 'Docs' }));
      await u.click(screen.getByRole('radio', { name: 'Preview' }));

      expect(await screen.findByTestId('md-preview')).toHaveTextContent('# Hi');
      expect(screen.queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();

      await u.click(screen.getByRole('radio', { name: 'Write' }));
      expect(screen.getByLabelText('Description (Markdown)')).toHaveValue('# Hi');
    });

    it('requires a URL before saving a URL contract', async () => {
      const u = user();
      const { onClose } = renderDialog({ scope: 'collection', collection });
      await u.click(screen.getByRole('tab', { name: 'Contract' }));
      expect(screen.queryByLabelText('OpenAPI spec URL')).not.toBeInTheDocument();
      await u.click(screen.getByRole('option', { name: 'From URL' }));
      await u.type(screen.getByLabelText('OpenAPI spec URL'), '   ');
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      expect(mocks.toastError).toHaveBeenCalledWith('Complete the contract source before saving');
      expect(mocks.loadContractSpec).not.toHaveBeenCalled();
      expect(mocks.updateCollection).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('validates a URL contract and saves the trimmed URL', async () => {
      const u = user();
      let resolve!: (v: { ok: boolean }) => void;
      mocks.loadContractSpec.mockReturnValue(new Promise((r) => (resolve = r)));
      const { onClose } = renderDialog({ scope: 'collection', collection });
      await u.click(screen.getByRole('tab', { name: 'Contract' }));
      await u.click(screen.getByRole('option', { name: 'From URL' }));
      await u.type(screen.getByLabelText('OpenAPI spec URL'), ' https://x/spec.yaml ');
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      const validating = screen.getByRole('button', { name: 'Checking contract…' });
      expect(validating).toBeDisabled();
      resolve({ ok: true });

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      const spec = { kind: 'openapi', source: 'url', url: 'https://x/spec.yaml' };
      expect(mocks.loadContractSpec).toHaveBeenCalledWith(spec);
      expect(mocks.updateCollection).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ contractSpec: spec })
      );
    });

    it('does not save when the contract fails to load', async () => {
      const u = user();
      mocks.loadContractSpec.mockResolvedValue({ ok: false, error: 'parse error' });
      const { onClose } = renderDialog({ scope: 'collection', collection });
      await u.click(screen.getByRole('tab', { name: 'Contract' }));
      await u.click(screen.getByRole('option', { name: 'Inline (paste)' }));
      fireEvent.change(screen.getByLabelText('Inline OpenAPI spec'), {
        target: { value: 'openapi: 3.0.0' },
      });
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith('Contract could not be loaded', {
          description: 'parse error',
        })
      );
      expect(mocks.loadContractSpec).toHaveBeenCalledWith({
        kind: 'openapi',
        source: 'inline',
        inline: 'openapi: 3.0.0',
      });
      expect(mocks.updateCollection).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled();
    });

    it('requires inline content before saving an inline contract', async () => {
      const u = user();
      renderDialog({ scope: 'collection', collection });
      await u.click(screen.getByRole('tab', { name: 'Contract' }));
      await u.click(screen.getByRole('option', { name: 'Inline (paste)' }));
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.toastError).toHaveBeenCalledWith('Complete the contract source before saving');
    });

    it('removes the contract when switched back to none', async () => {
      const u = user();
      const { onClose } = renderDialog({
        scope: 'collection',
        collection: {
          ...collection,
          contractSpec: { kind: 'openapi', source: 'inline', inline: 'openapi: 3.0.0' },
        },
      });
      await u.click(screen.getByRole('tab', { name: 'Contract' }));
      expect(screen.getByLabelText('Inline OpenAPI spec')).toHaveValue('openapi: 3.0.0');
      await u.click(screen.getByRole('option', { name: 'No contract' }));
      expect(screen.queryByLabelText('Inline OpenAPI spec')).not.toBeInTheDocument();
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      expect(mocks.loadContractSpec).not.toHaveBeenCalled();
      expect(mocks.updateCollection).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ contractSpec: undefined })
      );
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('folder scope', () => {
    it('shows only auth, variables and scripts with folder copy', async () => {
      const u = user();
      renderDialog({ scope: 'folder', collectionId: 'c1', item: folder() });
      expect(
        screen.getByRole('dialog', { name: 'Folder settings for Orders' })
      ).toBeInTheDocument();
      expect(await help(u, 'folder auth')).toHaveTextContent(/nearest folder wins/);
      expect(screen.queryByRole('tab', { name: 'Docs' })).not.toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: 'Contract' })).not.toBeInTheDocument();
      expect(screen.queryByText('Move contract to collection')).not.toBeInTheDocument();

      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      const variablesHelp = await help(u, 'folder variables');
      expect(variablesHelp).toHaveTextContent(/override collection, environment and global/);
      expect(variablesHelp).not.toHaveTextContent(/Mark a variable local/);
      await u.click(screen.getByRole('button', { name: /Add variable/ }));
      expect(
        screen.queryByRole('button', { name: 'Keep local (exclude from export)' })
      ).not.toBeInTheDocument();

      await u.click(screen.getByRole('tab', { name: 'Scripts' }));
      expect(await help(u, 'folder scripts')).toHaveTextContent(
        /after the scripts of the collection/
      );
    });

    it('saves folder drafts to the folder item without docs or contract', async () => {
      const u = user();
      const { onClose } = renderDialog({
        scope: 'folder',
        collectionId: 'c1',
        item: folder({ preRequestScript: 'pre()' }),
      });
      await u.click(screen.getByRole('button', { name: 'Bearer' }));
      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      await u.click(screen.getByRole('button', { name: /Add variable/ }));
      await u.type(screen.getByLabelText('variable key'), 'id');
      await u.click(screen.getByRole('button', { name: 'Save settings' }));

      expect(mocks.updateCollection).not.toHaveBeenCalled();
      expect(mocks.updateCollectionItem).toHaveBeenCalledWith('c1', 'f1', {
        auth: expect.objectContaining({ type: 'bearer' }),
        preRequestScript: 'pre()',
        testScript: undefined,
        variables: [expect.objectContaining({ key: 'id' })],
      });
      expect(onClose).toHaveBeenCalled();
    });

    it('saves a bare folder with everything cleared', async () => {
      const u = user();
      renderDialog({ scope: 'folder', collectionId: 'c1', item: folder() });
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.updateCollectionItem).toHaveBeenCalledWith('c1', 'f1', {
        auth: undefined,
        preRequestScript: undefined,
        testScript: undefined,
        variables: undefined,
      });
    });

    it('rejects unnamed folder variables with a folder-scoped message', async () => {
      const u = user();
      renderDialog({ scope: 'folder', collectionId: 'c1', item: folder() });
      await u.click(screen.getByRole('tab', { name: 'Variables' }));
      await u.click(screen.getByRole('button', { name: /Add variable/ }));
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.toastError).toHaveBeenCalledWith('Folder variables must have a name');
      expect(mocks.updateCollectionItem).not.toHaveBeenCalled();
    });

    it('rejects duplicate folder variable names', async () => {
      const u = user();
      renderDialog({
        scope: 'folder',
        collectionId: 'c1',
        item: folder({
          variables: [
            { id: 'a', key: 'x', value: '1', enabled: true },
            { id: 'b', key: 'x', value: '2', enabled: true },
          ],
        }),
      });
      await u.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(mocks.toastError).toHaveBeenCalledWith('Folder variable names must be unique');
    });

    it('promotes a legacy folder contract to the collection', async () => {
      const u = user();
      const contractSpec = { kind: 'openapi', source: 'url', url: 'https://legacy' } as const;
      const { onClose } = renderDialog({
        scope: 'folder',
        collectionId: 'c1',
        item: folder({ contractSpec }),
      });
      expect(screen.getByText(/This folder has its own contract/)).toBeInTheDocument();
      await u.click(screen.getByRole('button', { name: 'Move contract to collection' }));

      expect(mocks.updateCollection).toHaveBeenCalledWith('c1', { contractSpec });
      expect(mocks.updateCollectionItem).toHaveBeenCalledWith('c1', 'f1', {
        contractSpec: undefined,
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Contract moved to the collection');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('names the folder in the discard prompt', async () => {
      const u = user();
      renderDialog({ scope: 'folder', collectionId: 'c1', item: folder() });
      await u.click(screen.getByRole('button', { name: 'Bearer' }));
      await u.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByText('Discard your changes to the folder settings?')).toBeInTheDocument();
    });
  });

  it('re-seeds drafts when the target changes', async () => {
    const u = user();
    const onClose = vi.fn();
    const { rerender } = render(
      <CollectionSettingsDialog target={{ scope: 'collection', collection }} onClose={onClose} />
    );
    await u.click(screen.getByRole('button', { name: 'Bearer' }));
    rerender(
      <CollectionSettingsDialog
        target={{ scope: 'folder', collectionId: 'c1', item: folder() }}
        onClose={onClose}
      />
    );
    expect(pressedAuthType()).toEqual(['Inherit from parent']);
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('CollectionSettingsDialog script permissions', () => {
  const clearPermissions = () => {
    const { collectionScriptPermissions: _omit, ...rest } = useSettingsStore.getState().settings;
    useSettingsStore.setState({ settings: rest });
  };
  beforeEach(() => {
    vi.clearAllMocks();
    clearPermissions();
  });
  afterEach(clearPermissions);

  it('starts with both switches off and saves an opt-in to local settings', async () => {
    const u = user();
    const { onClose } = renderDialog({ scope: 'collection', collection });
    await u.click(screen.getByRole('tab', { name: 'Scripts' }));
    const vault = screen.getByRole('switch', { name: /Allow vault access/ });
    const jar = screen.getByRole('switch', { name: /whole cookie jar/ });
    expect(vault).not.toBeChecked();
    expect(jar).not.toBeChecked();

    await u.click(vault);
    await u.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().settings.collectionScriptPermissions).toEqual({
      c1: { vault: true },
    });
    // Never written onto the collection itself.
    expect(mocks.updateCollection.mock.calls[0]?.[1]).not.toHaveProperty('scriptPermissions');
  });

  it('seeds the switches from local settings and counts a change as unsaved', async () => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionScriptPermissions: { c1: { fullCookieJar: true } } },
    }));
    const u = user();
    const { onClose } = renderDialog({ scope: 'collection', collection });
    await u.click(screen.getByRole('tab', { name: 'Scripts' }));
    const jar = screen.getByRole('switch', { name: /whole cookie jar/ });
    expect(jar).toBeChecked();
    expect(screen.getByText(/cookies of every site/)).toBeInTheDocument();
    await u.click(jar);
    expect(screen.queryByText(/cookies of every site/)).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.getByText('Discard your changes to the collection settings?')
    ).toBeInTheDocument();
  });

  it('has no permission switches at folder scope', async () => {
    const u = user();
    renderDialog({ scope: 'folder', collectionId: 'c1', item: folder() });
    await u.click(screen.getByRole('tab', { name: 'Scripts' }));
    expect(screen.queryByRole('switch', { name: /Allow vault access/ })).not.toBeInTheDocument();
  });
});
