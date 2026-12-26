import { isLocalProvider, type Provider } from '@shared/protocol/ai/types';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { ProviderConnectionDraft } from '../lib/providerConnection';
import { PROVIDER_DEFAULT_BASE, providerRequiresApiKey } from '../lib/providerPolicy';
import type { AiLabProviderConfig } from '../types';
import { FieldLabel } from './FieldLabel';

export const PROVIDER_OPTIONS: Array<{
  value: Provider;
  label: string;
  needsBaseUrl: boolean;
}> = [
  { value: 'ollama', label: 'Ollama (local)', needsBaseUrl: true },
  {
    value: 'openai-compatible',
    label: 'OpenAI-compatible (LM Studio, vLLM, Groq…)',
    needsBaseUrl: true,
  },
  { value: 'openai', label: 'OpenAI', needsBaseUrl: false },
  { value: 'anthropic', label: 'Anthropic', needsBaseUrl: false },
  { value: 'openrouter', label: 'OpenRouter', needsBaseUrl: false },
  { value: 'huggingface', label: 'HuggingFace Inference Providers', needsBaseUrl: false },
  { value: 'azure-openai', label: 'Azure OpenAI', needsBaseUrl: true },
  { value: 'gemini', label: 'Google Gemini', needsBaseUrl: false },
  { value: 'bedrock', label: 'Amazon Bedrock', needsBaseUrl: true },
];

export interface ProviderCredentialDraft {
  label: string;
  baseUrl: string;
  /** Short-lived form value. It is handed directly to the keychain workflow. */
  apiKey: string;
}

export function ConnectProviderEditor({
  connecting,
  onConnect,
}: {
  connecting: boolean;
  onConnect: (draft: ProviderConnectionDraft) => Promise<boolean>;
}) {
  const [provider, setProvider] = useState<Provider>('ollama');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState(PROVIDER_DEFAULT_BASE.ollama);
  const [apiKey, setApiKey] = useState('');
  const selectedProvider = PROVIDER_OPTIONS.find((option) => option.value === provider)!;

  const onProviderChange = (next: Provider) => {
    setProvider(next);
    setBaseUrl(PROVIDER_DEFAULT_BASE[next]);
    if (!label.trim()) {
      setLabel(
        PROVIDER_OPTIONS.find((option) => option.value === next)?.label.split(' (')[0] ?? ''
      );
    }
  };

  const connect = async () => {
    const name = label.trim();
    const resolvedBaseUrl = baseUrl.trim() || PROVIDER_DEFAULT_BASE[provider];
    if (!name) {
      toast.error('Enter a name for the provider.');
      return;
    }
    if (!resolvedBaseUrl) {
      toast.error('Enter the provider base URL.');
      return;
    }
    if (providerRequiresApiKey(provider) && !apiKey.trim()) {
      toast.error(`${selectedProvider.label} needs an API key.`);
      return;
    }
    if (await onConnect({ provider, label: name, baseUrl: resolvedBaseUrl, apiKey })) {
      setLabel('');
      setApiKey('');
    }
  };

  return (
    <div className="mb-3 space-y-4 rounded-sp-card bg-sp-surface-lo p-3">
      <div className="space-y-1.5">
        <FieldLabel htmlFor="ailab-provider-type">Provider</FieldLabel>
        <Select value={provider} onValueChange={(value) => onProviderChange(value as Provider)}>
          <SelectTrigger id="ailab-provider-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="ailab-provider-name">Name</FieldLabel>
        <Input
          id="ailab-provider-name"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="Local Ollama"
        />
      </div>
      {(selectedProvider.needsBaseUrl || isLocalProvider(provider)) && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="ailab-provider-baseurl">Base URL</FieldLabel>
          <Input
            id="ailab-provider-baseurl"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="http://localhost:11434"
          />
        </div>
      )}
      <div className="space-y-1.5">
        <FieldLabel htmlFor="ailab-provider-key">
          {providerRequiresApiKey(provider) ? 'API key' : 'API key (optional)'}
        </FieldLabel>
        <Input
          id="ailab-provider-key"
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={
            provider === 'huggingface'
              ? 'hf_…'
              : provider === 'bedrock'
                ? 'Bedrock API key, or {"accessKeyId":…,"secretAccessKey":…}'
                : undefined
          }
        />
        <p className="text-sp-11 text-sp-muted">
          Saved in your OS keychain once the connection works.
        </p>
      </div>
      <Button
        variant="cta"
        size="cta"
        className="w-full"
        disabled={connecting}
        onClick={() => void connect()}
      >
        {connecting ? 'Connecting…' : 'Connect provider'}
      </Button>
    </div>
  );
}

export function EditProviderCredentials({
  config,
  saving,
  onSave,
  onCancel,
}: {
  config: AiLabProviderConfig;
  saving: boolean;
  onSave: (draft: ProviderCredentialDraft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ProviderCredentialDraft>({
    label: config.label,
    baseUrl: config.baseUrl ?? '',
    apiKey: '',
  });

  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);

  return (
    <div className="mt-3 space-y-3">
      <div className="space-y-1.5">
        <FieldLabel htmlFor={`provider-name-${config.id}`}>Provider name</FieldLabel>
        <Input
          id={`provider-name-${config.id}`}
          ref={nameRef}
          value={draft.label}
          onChange={(event) => setDraft({ ...draft, label: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor={`provider-url-${config.id}`}>Provider base URL</FieldLabel>
        <Input
          id={`provider-url-${config.id}`}
          value={draft.baseUrl}
          placeholder={PROVIDER_DEFAULT_BASE[config.provider] || 'https://…'}
          onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor={`provider-key-${config.id}`}>
          {config.apiKeyHandleId ? 'Replace API key' : 'API key'}
        </FieldLabel>
        <Input
          id={`provider-key-${config.id}`}
          type="password"
          value={draft.apiKey}
          placeholder={config.apiKeyHandleId ? 'Leave empty to keep the current key' : undefined}
          onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
        />
      </div>
      <div className="flex gap-1">
        <Button size="sm" variant="outline" disabled={saving} onClick={() => onSave(draft)}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
