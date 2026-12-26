import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { plural } from '../lib/plural';
import { effectiveProviderBaseUrl } from '../lib/providerPolicy';
import type { AiLabProviderConfig } from '../types';
import { CapabilityOverrides } from './CapabilityOverrides';
import { EditProviderCredentials, type ProviderCredentialDraft } from './ProviderCredentialEditor';

interface ProviderCatalogProps {
  providers: AiLabProviderConfig[];
  busy: { id: string; action: 'test' | 'discover' } | null;
  onDiscover: (config: AiLabProviderConfig) => void;
  onRemove: (config: AiLabProviderConfig) => void;
  onSaveCredentials: (
    config: AiLabProviderConfig,
    draft: ProviderCredentialDraft
  ) => Promise<boolean>;
  onTest: (config: AiLabProviderConfig) => void;
  onUpdateProvider: (id: string, patch: Partial<AiLabProviderConfig>) => void;
}

export function ProviderCatalog({
  providers,
  busy,
  onDiscover,
  onRemove,
  onSaveCredentials,
  onTest,
  onUpdateProvider,
}: ProviderCatalogProps) {
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [savingCredentials, setSavingCredentials] = useState(false);

  const saveCredentials = async (config: AiLabProviderConfig, draft: ProviderCredentialDraft) => {
    setSavingCredentials(true);
    try {
      if (await onSaveCredentials(config, draft)) setEditingProviderId(null);
    } finally {
      setSavingCredentials(false);
    }
  };

  return (
    <div className="space-y-2">
      {providers.map((config) => {
        const isEditing = editingProviderId === config.id;
        const busyWith = busy?.id === config.id ? busy.action : null;
        return (
          <section
            key={config.id}
            aria-label={config.label}
            className="rounded-sp-card bg-sp-surface-lo p-3 text-sp-12"
          >
            <div className="flex items-baseline gap-2">
              <h3 className="mr-auto truncate text-sp-13 font-medium text-sp-text">
                {config.label}
              </h3>
              <span className="shrink-0 text-sp-muted">
                {plural(config.models.length, 'model')}
              </span>
            </div>
            <p
              className="mt-0.5 truncate font-mono text-sp-11 text-sp-muted"
              title={effectiveProviderBaseUrl(config)}
            >
              {effectiveProviderBaseUrl(config)}
            </p>
            {config.lastTest && !config.lastTest.ok && (
              <p className="mt-1 line-clamp-2 text-destructive" title={config.lastTest.error}>
                {config.lastTest.error ?? 'Connection failed'}
              </p>
            )}

            <div className="mt-2 grid grid-cols-2 gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                disabled={busyWith !== null}
                onClick={() => onTest(config)}
              >
                {busyWith === 'test' ? 'Testing…' : 'Test connection'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                disabled={busyWith !== null}
                onClick={() => onDiscover(config)}
              >
                {busyWith === 'discover' ? 'Refreshing…' : 'Refresh models'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                disabled={savingCredentials}
                onClick={() => setEditingProviderId(isEditing ? null : config.id)}
              >
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="justify-start text-destructive"
                onClick={() => onRemove(config)}
              >
                Remove
              </Button>
            </div>

            {isEditing && (
              <EditProviderCredentials
                key={config.id}
                config={config}
                saving={savingCredentials}
                onSave={(draft) => void saveCredentials(config, draft)}
                onCancel={() => setEditingProviderId(null)}
              />
            )}

            <CapabilityOverrides config={config} onUpdateProvider={onUpdateProvider} />
          </section>
        );
      })}
    </div>
  );
}
