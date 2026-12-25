import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
import { getElectronAPI } from '@/lib/shared/platform';
import { syncAssistantProvider } from '../lib/assistantProvider';
import { listModels, testConnection } from '../lib/llmClient';
import { buildModelOptions } from '../lib/modelOptions';
import { plural } from '../lib/plural';
import {
  connectAndAddProvider,
  deleteSecretHandle,
  type ProviderConnectionDraft,
  replaceSecretHandle,
  splitDiscoveredModels,
} from '../lib/providerConnection';
import { effectiveProviderBaseUrl } from '../lib/providerPolicy';
import { useAiLabStore } from '../store/useAiLabStore';
import type { AiLabProviderConfig } from '../types';
import { AssistantProviderPicker } from './AssistantProviderPicker';
import { ModelCatalog } from './ModelCatalog';
import { ProviderCatalog } from './ProviderCatalog';
import { ConnectProviderEditor, type ProviderCredentialDraft } from './ProviderCredentialEditor';

export function ProviderManager() {
  const providers = useAiLabStore((state) => state.providers);
  const favoriteModelKeys = useAiLabStore((state) => state.favoriteModelKeys);
  const recentModelKeys = useAiLabStore((state) => state.recentModelKeys);
  const addProvider = useAiLabStore((state) => state.addProvider);
  const updateProvider = useAiLabStore((state) => state.updateProvider);
  const removeProvider = useAiLabStore((state) => state.removeProvider);
  const setProviderModels = useAiLabStore((state) => state.setProviderModels);
  const toggleFavoriteModel = useAiLabStore((state) => state.toggleFavoriteModel);

  const providerList = useMemo(() => Object.values(providers), [providers]);
  // Keep the assistant's copy of a shared provider in step (new key, removal).
  // Not before hydration: an empty list then is not a removal.
  useEffect(() => {
    if (!useAiLabStore.persist.hasHydrated()) return;
    if (syncAssistantProvider(providers) === 'cleared') {
      toast.info('The AI assistant went back to its own provider settings.');
    }
  }, [providers]);
  const modelOptions = useMemo(
    () => buildModelOptions(providers, { favoriteModelKeys, recentModelKeys }),
    [providers, favoriteModelKeys, recentModelKeys]
  );
  const favoriteSet = useMemo(() => new Set(favoriteModelKeys), [favoriteModelKeys]);
  const [showAdd, setShowAdd] = useState(providerList.length === 0);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState<{ id: string; action: 'test' | 'discover' } | null>(null);
  const [removing, setRemoving] = useState<AiLabProviderConfig | null>(null);

  const { confirm: confirmRemove, DialogComponent: RemoveProviderDialog } = useConfirmDialog({
    title: removing ? `Remove ${removing.label}?` : '',
    description: 'Its API key and model list are removed too.',
    confirmText: 'Remove provider',
    variant: 'destructive',
  });

  const connect = async (draft: ProviderConnectionDraft): Promise<boolean> => {
    const electron = getElectronAPI();
    if (!electron) {
      toast.error('Providers can only be added in the desktop app.');
      return false;
    }
    setConnecting(true);
    try {
      const result = await connectAndAddProvider(draft, {
        storeSecret: electron.secrets.store,
        deleteSecret: electron.secrets.delete,
        discoverModels: listModels,
        addProvider,
      });
      if (!result.ok) {
        toast.error(`Could not connect: ${result.error}`);
        return false;
      }
      toast.success(`Connected ${draft.label} with ${plural(result.modelCount, 'model')}`);
      setShowAdd(false);
      return true;
    } finally {
      setConnecting(false);
    }
  };

  const discover = async (config: AiLabProviderConfig) => {
    setBusy({ id: config.id, action: 'discover' });
    try {
      const result = await listModels({
        provider: config.provider,
        baseUrl: effectiveProviderBaseUrl(config),
        ...(config.apiKeyHandleId ? { apiKeyHandleId: config.apiKeyHandleId } : {}),
      });
      if (!result.ok) {
        updateProvider(config.id, { lastTest: { ok: false, at: Date.now(), error: result.error } });
        toast.error(`Could not refresh the models: ${result.error}`);
        return;
      }
      const { models, modelDetails } = splitDiscoveredModels(result.models);
      setProviderModels(config.id, models, modelDetails);
      updateProvider(config.id, {
        lastTest: { ok: true, at: Date.now(), modelCount: models.length },
      });
      toast.success(`Refreshed ${config.label}: ${plural(models.length, 'model')}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateProvider(config.id, { lastTest: { ok: false, at: Date.now(), error: message } });
      toast.error(`Could not refresh the models: ${message}`);
    } finally {
      setBusy(null);
    }
  };

  const test = async (config: AiLabProviderConfig) => {
    setBusy({ id: config.id, action: 'test' });
    try {
      const result = await testConnection({
        provider: config.provider,
        baseUrl: effectiveProviderBaseUrl(config),
        ...(config.apiKeyHandleId ? { apiKeyHandleId: config.apiKeyHandleId } : {}),
      });
      if (result.ok) {
        updateProvider(config.id, {
          lastTest: { ok: true, at: Date.now(), modelCount: result.modelCount },
        });
        toast.success(`Connected to ${config.label} with ${plural(result.modelCount, 'model')}`);
      } else {
        updateProvider(config.id, { lastTest: { ok: false, at: Date.now(), error: result.error } });
        toast.error(`Connection failed: ${result.error}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateProvider(config.id, { lastTest: { ok: false, at: Date.now(), error: message } });
      toast.error(`Connection failed: ${message}`);
    } finally {
      setBusy(null);
    }
  };

  const saveCredentials = async (
    config: AiLabProviderConfig,
    draft: ProviderCredentialDraft
  ): Promise<boolean> => {
    if (!draft.label.trim()) return false;
    const patch: Partial<AiLabProviderConfig> = {
      label: draft.label.trim(),
      baseUrl: draft.baseUrl.trim() || undefined,
    };
    if (draft.apiKey.trim()) {
      const secrets = getElectronAPI()?.secrets;
      if (!secrets) {
        toast.error('API keys can only be updated in the desktop app.');
        return false;
      }
      const replacement = await replaceSecretHandle(
        {
          value: draft.apiKey.trim(),
          label: `${draft.label.trim()} key`,
          ...(config.apiKeyHandleId ? { oldHandleId: config.apiKeyHandleId } : {}),
        },
        {
          storeSecret: secrets.store,
          deleteSecret: secrets.delete,
          commitHandle: (handleId) =>
            updateProvider(config.id, { ...patch, apiKeyHandleId: handleId }),
        }
      );
      if (!replacement.ok) {
        toast.error(`Could not update the API key: ${replacement.error}`);
        return false;
      }
      if (replacement.cleanupWarning) toast.warning(replacement.cleanupWarning);
    } else {
      updateProvider(config.id, patch);
    }
    toast.success(`Updated ${draft.label.trim()}`);
    return true;
  };

  const handleRemove = async (config: AiLabProviderConfig) => {
    setRemoving(config);
    if (!(await confirmRemove())) {
      setRemoving(null);
      return;
    }
    if (config.apiKeyHandleId) {
      const secrets = getElectronAPI()?.secrets;
      if (!secrets) {
        toast.error('The provider key can only be removed in the desktop app.');
        setRemoving(null);
        return;
      }
      const cleanup = await deleteSecretHandle(secrets.delete, config.apiKeyHandleId);
      if (!cleanup.ok) {
        toast.error(`Could not remove the provider key: ${cleanup.error}`);
        setRemoving(null);
        return;
      }
    }
    removeProvider(config.id);
    setRemoving(null);
  };

  return (
    <div className="grid h-full min-h-0 gap-pane grid-cols-[minmax(300px,360px)_minmax(0,1fr)] max-[1000px]:grid-cols-[300px_minmax(0,1fr)]">
      <aside className="sp-floater relative min-h-0 overflow-auto rounded-sp-panel p-3">
        <div className="mb-3 flex min-h-7 items-center justify-between gap-2">
          <h2 className="text-sp-14 font-semibold text-sp-text">Providers</h2>
          {(providerList.length > 0 || !showAdd) && (
            <Button variant="outline" size="sm" onClick={() => setShowAdd(!showAdd)}>
              {showAdd ? 'Cancel' : 'Add provider'}
            </Button>
          )}
        </div>

        {showAdd && <ConnectProviderEditor connecting={connecting} onConnect={connect} />}
        <ProviderCatalog
          providers={providerList}
          busy={busy}
          onTest={(config) => void test(config)}
          onDiscover={(config) => void discover(config)}
          onRemove={(config) => void handleRemove(config)}
          onSaveCredentials={saveCredentials}
          onUpdateProvider={updateProvider}
        />
      </aside>

      <section className="sp-floater relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-sp-panel">
        <div className="flex shrink-0 flex-wrap items-center gap-3 px-4 pt-3">
          <div className="mr-auto flex items-center gap-1">
            <h2 className="text-sp-14 font-semibold text-sp-text">Models</h2>
            <HelpTip label="Models">
              Favorites and recent models come first when you pick a model for a run.
            </HelpTip>
          </div>
          <AssistantProviderPicker options={modelOptions} />
        </div>
        <ModelCatalog
          options={modelOptions}
          favoriteKeys={favoriteSet}
          onToggleFavorite={toggleFavoriteModel}
        />
      </section>
      <RemoveProviderDialog />
    </div>
  );
}
