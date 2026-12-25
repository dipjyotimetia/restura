import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiChatStore } from '@/features/ai/store';
import { useAiLabStore } from '../../store/useAiLabStore';
import { ProviderManager } from '../ProviderManager';

vi.mock('../ModelCatalog', () => ({ ModelCatalog: () => <div>Model catalog</div> }));

const mocks = vi.hoisted(() => ({
  listModels: vi.fn(),
  testConnection: vi.fn(),
  connectAndAddProvider: vi.fn(),
  replaceSecretHandle: vi.fn(),
  deleteSecretHandle: vi.fn(),
  splitDiscoveredModels: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  electronApi: {
    secrets: { store: vi.fn(), delete: vi.fn() },
  },
}));

vi.mock('../../lib/llmClient', () => ({
  listModels: mocks.listModels,
  testConnection: mocks.testConnection,
}));
vi.mock('../../lib/providerConnection', () => ({
  connectAndAddProvider: mocks.connectAndAddProvider,
  replaceSecretHandle: mocks.replaceSecretHandle,
  deleteSecretHandle: mocks.deleteSecretHandle,
  splitDiscoveredModels: mocks.splitDiscoveredModels,
}));
vi.mock('@/lib/shared/platform', () => ({ getElectronAPI: () => mocks.electronApi }));
vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    info: mocks.toastInfo,
  },
}));

function seedProvider() {
  useAiLabStore.setState({
    providers: {
      cfg: {
        id: 'cfg',
        provider: 'openai-compatible',
        label: 'Gateway',
        baseUrl: 'https://example.test',
        pricingKnown: false,
        isLocal: true,
        models: ['custom'],
        createdAt: 0,
      },
    },
    prompts: {},
    datasets: {},
    evalConfigs: {},
    favoriteModelKeys: [],
    recentModelKeys: [],
    agentSuites: {},
  });
}

describe('ProviderManager capability overrides', () => {
  beforeEach(() => {
    seedProvider();
    vi.clearAllMocks();
    mocks.splitDiscoveredModels.mockImplementation((models: Array<{ id: string }>) => ({
      models: models.map((model) => model.id),
      modelDetails: {},
    }));
  });

  it('requires assertion confirmation, labels saved overrides, and resets them', () => {
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Change custom capabilities' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tool calling' }));
    expect(screen.getByRole('button', { name: 'Save capabilities' })).toBeDisabled();

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I confirm this model supports these capabilities',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));

    expect(screen.getByText('Changed')).toBeInTheDocument();
    expect(useAiLabStore.getState().providers.cfg?.capabilityOverrides?.custom?.toolCalling).toBe(
      true
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change custom capabilities' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to reported' }));

    expect(screen.queryByText('Changed')).not.toBeInTheDocument();
    expect(useAiLabStore.getState().providers.cfg?.capabilityOverrides).toBeUndefined();
  });

  it('requires confirmation for local-zero cost and resets it to unknown', () => {
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Change cost' }));
    expect(screen.getByRole('button', { name: 'Mark as free' })).toBeDisabled();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I confirm this provider runs locally and charges nothing',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark as free' }));

    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(useAiLabStore.getState().providers.cfg?.costPolicy).toBe('local-zero');

    fireEvent.click(screen.getByRole('button', { name: 'Change cost' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to unknown' }));

    expect(screen.queryByText('Free')).not.toBeInTheDocument();
    expect(useAiLabStore.getState().providers.cfg?.costPolicy).toBe('unknown');
  });

  it('shows the first ten models of a long list', () => {
    useAiLabStore.getState().updateProvider('cfg', {
      models: Array.from({ length: 12 }, (_, i) => `m${i}`),
    });
    render(<ProviderManager />);
    const change = () => screen.getAllByRole('button', { name: /^Change m\d+ capabilities$/ });
    expect(change()).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'Show more (2 left)' }));
    expect(change()).toHaveLength(12);
  });

  it('does not persist draft capability changes when the editor is closed', () => {
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Change custom capabilities' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tool calling' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(useAiLabStore.getState().providers.cfg?.capabilityOverrides).toBeUndefined();
  });

  it('offers only the capabilities the desktop app can use', () => {
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Change custom capabilities' }));

    for (const unsupported of [
      'Structured output',
      'Reasoning controls',
      'Continuation',
      'Image',
      'Audio',
      'Document',
    ]) {
      expect(screen.queryByRole('checkbox', { name: unsupported })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('checkbox', { name: 'Tool calling' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Parallel tool calls' })).toBeInTheDocument();
  });

  it('opens the edit form above the model list and moves to it', () => {
    render(<ProviderManager />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const name = screen.getByRole('textbox', { name: 'Provider name' });
    expect(name).toHaveFocus();
    const models = screen.getByRole('button', { name: 'Change custom capabilities' });
    expect(name.compareDocumentPosition(models)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('validates and completes the provider connection workflow', async () => {
    useAiLabStore.setState({ providers: {} });
    mocks.connectAndAddProvider.mockResolvedValue({ ok: true, modelCount: 2 });
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect provider' }));
    expect(mocks.toastError).toHaveBeenCalledWith('Enter a name for the provider.');

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Local models' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect provider' }));

    await waitFor(() => expect(mocks.connectAndAddProvider).toHaveBeenCalledOnce());
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Connected Local models with 2 models');
    expect(screen.getByRole('button', { name: 'Add provider' })).toBeInTheDocument();
  });

  it('records successful and failed connection tests and catalog refreshes', async () => {
    mocks.testConnection
      .mockResolvedValueOnce({ ok: true, modelCount: 3 })
      .mockResolvedValueOnce({ ok: false, error: 'offline' });
    mocks.listModels
      .mockResolvedValueOnce({ ok: true, models: [{ id: 'new-model' }] })
      .mockResolvedValueOnce({ ok: false, error: 'catalog offline' });
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(mocks.testConnection).toHaveBeenCalledTimes(1));
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Connected to Gateway with 3 models');

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(mocks.testConnection).toHaveBeenCalledTimes(2));
    expect(mocks.toastError).toHaveBeenCalledWith('Connection failed: offline');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
    await waitFor(() => expect(mocks.listModels).toHaveBeenCalledTimes(1));
    expect(useAiLabStore.getState().providers.cfg?.models).toEqual(['new-model']);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
    await waitFor(() => expect(mocks.listModels).toHaveBeenCalledTimes(2));
    expect(mocks.toastError).toHaveBeenCalledWith('Could not refresh the models: catalog offline');
  });

  it('edits provider fields and exercises dependent capability toggles', async () => {
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Provider name'), { target: { value: ' Updated ' } });
    fireEvent.change(screen.getByLabelText('Provider base URL'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Provider name')).not.toBeInTheDocument());
    expect(useAiLabStore.getState().providers.cfg?.label).toBe('Updated');
    expect(useAiLabStore.getState().providers.cfg?.baseUrl).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Change custom capabilities' }));
    const parallel = screen.getByRole('checkbox', { name: 'Parallel tool calls' });
    expect(parallel).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tool calling' }));
    fireEvent.click(parallel);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tool calling' }));
    expect(parallel).not.toBeChecked();
  });

  it('prevents opening another credential editor while a save is pending', async () => {
    let resolveReplacement: (value: { ok: true; handleId: string }) => void;
    mocks.replaceSecretHandle.mockReturnValue(
      new Promise<{ ok: true; handleId: string }>((resolve) => {
        resolveReplacement = resolve;
      })
    );
    useAiLabStore.setState((state) => ({
      providers: {
        ...state.providers,
        other: {
          id: 'other',
          provider: 'openai',
          label: 'Other gateway',
          pricingKnown: false,
          isLocal: false,
          models: [],
          createdAt: 1,
        },
      },
    }));
    render(<ProviderManager />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'new-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(mocks.replaceSecretHandle).toHaveBeenCalledOnce());
    expect(screen.getAllByRole('button', { name: 'Edit' })[1]).toBeDisabled();

    resolveReplacement!({ ok: true, handleId: 'new-handle' });
    await waitFor(() => expect(screen.queryByLabelText('Provider name')).not.toBeInTheDocument());
  });

  it('surfaces thrown provider operations and closes advanced cost editing', async () => {
    mocks.testConnection.mockRejectedValue(new Error('test exploded'));
    mocks.listModels.mockRejectedValue('refresh exploded');
    render(<ProviderManager />);

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Connection failed: test exploded')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        'Could not refresh the models: refresh exploded'
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change cost' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('checkbox', {
        name: 'I confirm this provider runs locally and charges nothing',
      })
    ).not.toBeInTheDocument();
  });
});

describe('ProviderManager assistant provider sync', () => {
  it('tells the user when the provider the assistant shared is removed', async () => {
    seedProvider();
    useAiChatStore.setState({
      sharedProvider: {
        labConfigId: 'removed',
        label: 'Old',
        provider: 'openai',
        model: 'm',
      },
    } as never);
    render(<ProviderManager />);
    await waitFor(() => expect(useAiChatStore.getState().sharedProvider).toBeNull());
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      'The AI assistant went back to its own provider settings.'
    );
  });
});
