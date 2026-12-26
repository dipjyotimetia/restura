import { resolveBaseUrl } from '@shared/protocol/ai/provider-routes';
import { CLOUD_PROVIDERS, getProviderModule } from '@shared/protocol/ai/providers';
import { redactBody } from '@shared/protocol/ai/redaction';
import type { ChatProvider, CloudProvider } from '@shared/protocol/ai/types';
import { useId, useState } from 'react';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { HelpTip } from '@/components/ui/spatial';
import { AI_PROVIDER_LABELS, providerReadiness } from '@/features/ai/lib/providerReadiness';
import { type Conversation, useAiChatStore } from '@/features/ai/store';
import { getElectronAPI } from '@/lib/shared/platform';

// The chat panel talks to the cloud providers plus a local OpenAI-compatible
// endpoint (Ollama/LM Studio/vLLM at a user-supplied base URL, no API key).
const PROVIDER_LABELS = AI_PROVIDER_LABELS;

type KeyStatus = { kind: 'error' | 'success' | 'pending'; message: string };

const CHAT_PROVIDERS: readonly ChatProvider[] = [...CLOUD_PROVIDERS, 'openai-compatible'];

/**
 * Redact secret-shaped content from conversation message text before export.
 * The UI promises that an export replaces recognized secrets; raw-mode messages can
 * carry unredacted secrets in their text (or an assistant reply that echoed one
 * back), so apply the same default-mode redaction the prompt builder uses. API
 * keys themselves are never in conversations — they live as handle refs in
 * providerConfigs, which are NOT exported.
 */
function redactConversationsForExport(
  conversations: Record<string, Conversation>
): Record<string, Conversation> {
  const out: Record<string, Conversation> = {};
  for (const [id, conv] of Object.entries(conversations)) {
    out[id] = {
      ...conv,
      messages: conv.messages.map((m) => ({
        ...m,
        text: redactBody(m.text, 'default'),
        ...(m.errorMessage ? { errorMessage: redactBody(m.errorMessage, 'default') } : {}),
      })),
    };
  }
  return out;
}

export function ProviderSettings() {
  // Granular selectors: this drawer must NOT subscribe to `conversations`, which
  // churns on every streamed delta — it would re-render the whole settings panel
  // mid-stream. `providerConfigs` only changes on key/model edits. Conversations
  // are read lazily from the store inside the export/clear handlers.
  const activeProvider = useAiChatStore((s) => s.activeProvider);
  const providerConfigs = useAiChatStore((s) => s.providerConfigs);
  const setActiveProvider = useAiChatStore((s) => s.setActiveProvider);
  const setProviderConfig = useAiChatStore((s) => s.setProviderConfig);
  const deleteConversation = useAiChatStore((s) => s.deleteConversation);

  const idBase = useId();
  const [pendingKeys, setPendingKeys] = useState<Record<CloudProvider, string>>({
    openai: '',
    anthropic: '',
    openrouter: '',
  });
  // The question on show: remove this provider's key, or delete every conversation.
  const [confirming, setConfirming] = useState<CloudProvider | 'conversations' | null>(null);
  // Per-provider outcome of the last save / connection test, shown inline.
  const [keyStatus, setKeyStatus] = useState<Partial<Record<CloudProvider, KeyStatus>>>({});
  const setStatus = (provider: CloudProvider, status: KeyStatus | null) =>
    setKeyStatus((s) => {
      const next = { ...s };
      if (status) next[provider] = status;
      else delete next[provider];
      return next;
    });
  // Local (openai-compatible) provider draft: base URL + model id, no API key.
  const localCfg = providerConfigs['openai-compatible'];
  const [localBaseUrl, setLocalBaseUrl] = useState(localCfg?.baseUrlOverride ?? '');
  const [localModel, setLocalModel] = useState(localCfg?.defaultModel ?? '');

  const url = localBaseUrl.trim();
  const model = localModel.trim();
  const localSaved = localCfg?.baseUrlOverride === url && localCfg.defaultModel === model;

  const saveLocal = () => {
    if (!url || !model) return;
    setProviderConfig('openai-compatible', {
      provider: 'openai-compatible',
      defaultModel: model,
      baseUrlOverride: url,
    });
    adoptIfActiveUnusable('openai-compatible');
  };

  // When the active provider can't be used yet, switch to the one the user just
  // configured, so saving a first key makes chat work without a second step.
  const adoptIfActiveUnusable = (provider: ChatProvider) => {
    const st = useAiChatStore.getState();
    if (st.activeProvider === provider) return;
    if (providerReadiness(st.activeProvider, st.providerConfigs[st.activeProvider]) !== 'ready') {
      setActiveProvider(provider);
    }
  };

  const saveKey = async (provider: CloudProvider) => {
    const value = pendingKeys[provider].trim();
    if (!value) return;
    const api = getElectronAPI()?.secrets;
    if (!api) {
      setStatus(provider, {
        kind: 'error',
        message: 'Could not save the key: secure storage is not available in this build.',
      });
      return;
    }
    let result: Awaited<ReturnType<typeof api.store>>;
    try {
      result = await api.store({ scope: `ai:${provider}`, value, label: `${provider} key` });
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (!result.ok) {
      setStatus(provider, {
        kind: 'error',
        message: `Could not save the key: ${'error' in result ? result.error : 'unknown error'}`,
      });
      return;
    }
    setStatus(provider, null);
    const providerModule = getProviderModule(provider);
    const defaultModel =
      providerConfigs[provider]?.defaultModel ?? providerModule.models[0]?.id ?? '';
    setProviderConfig(provider, {
      provider,
      defaultModel,
      apiKeyRef: { kind: 'handle', id: result.id, label: `${provider} key` },
    });
    setPendingKeys((p) => ({ ...p, [provider]: '' }));
    adoptIfActiveUnusable(provider);
  };

  // Validate the saved key with the provider over the existing (handle-only)
  // connection-test IPC; the key itself never returns to the renderer.
  const testKey = async (provider: CloudProvider) => {
    const cfg = useAiChatStore.getState().providerConfigs[provider];
    const handleId = cfg?.apiKeyRef?.id;
    if (!handleId) return;
    const testConnection = getElectronAPI()?.aiLab?.testConnection;
    if (!testConnection) {
      setStatus(provider, {
        kind: 'error',
        message: 'Connection test is not available in this build.',
      });
      return;
    }
    setStatus(provider, { kind: 'pending', message: 'Testing connection…' });
    try {
      const res = await testConnection({
        provider,
        baseUrl: resolveBaseUrl(provider, cfg.baseUrlOverride),
        apiKeyHandleId: handleId,
      });
      setStatus(
        provider,
        res.ok
          ? {
              kind: 'success',
              message: `Connected. ${res.modelCount} model${res.modelCount === 1 ? '' : 's'} available.`,
            }
          : { kind: 'error', message: `Connection failed: ${res.error}` }
      );
    } catch (e) {
      setStatus(provider, {
        kind: 'error',
        message: `Connection failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  };

  const clearKey = async (provider: CloudProvider) => {
    const handleId = providerConfigs[provider]?.apiKeyRef?.id;
    const api = getElectronAPI()?.secrets;
    if (handleId && api) {
      await api.delete(handleId);
    }
    setProviderConfig(provider, null);
    setStatus(provider, null);
  };

  const exportAll = () => {
    const conversations = useAiChatStore.getState().conversations;
    const blob = new Blob(
      [
        JSON.stringify(
          { conversations: redactConversationsForExport(conversations), exportedAt: Date.now() },
          null,
          2
        ),
      ],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `restura-ai-chats-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const clearAll = () => {
    const conversations = useAiChatStore.getState().conversations;
    for (const id of Object.keys(conversations)) deleteConversation(id);
  };

  return (
    <div className="space-y-6">
      <SharedProviderNotice />
      <div className="space-y-2">
        <Label htmlFor="ai-active-provider" className="text-sm">
          Active provider
        </Label>
        <Select value={activeProvider} onValueChange={(v) => setActiveProvider(v as ChatProvider)}>
          <SelectTrigger id="ai-active-provider" className="w-60">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHAT_PROVIDERS.map((p) => (
              <SelectItem key={p} value={p}>
                {PROVIDER_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <p className="text-sp-12 text-muted-foreground">
        API keys are stored encrypted in the OS keychain and never sent to Restura. Providers may
        keep prompts for up to 30 days; see your provider&apos;s privacy policy.
      </p>

      {CLOUD_PROVIDERS.map((provider) => {
        const cfg = providerConfigs[provider];
        const providerModule = getProviderModule(provider);
        return (
          <div key={provider} className="sp-floater space-y-3 rounded-sp-card p-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">{PROVIDER_LABELS[provider]}</h3>
              {cfg && (
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Test ${PROVIDER_LABELS[provider]} connection`}
                    disabled={keyStatus[provider]?.kind === 'pending'}
                    onClick={() => void testKey(provider)}
                  >
                    Test connection
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(provider)}>
                    Remove key
                  </Button>
                </div>
              )}
            </div>
            <InlineConfirm
              open={confirming === provider}
              onOpenChange={() => setConfirming(null)}
              title={`Remove the ${PROVIDER_LABELS[provider]} API key?`}
              description="It is deleted from the OS keychain. To use this provider again, enter the key again."
              confirmText="Remove key"
              variant="destructive"
              onConfirm={() => void clearKey(provider)}
            />
            {cfg ? (
              <div className="space-y-1">
                <Label htmlFor={`ai-model-${provider}`} className="text-xs">
                  Default model
                </Label>
                <Select
                  value={cfg.defaultModel}
                  onValueChange={(model) =>
                    setProviderConfig(provider, { ...cfg, defaultModel: model })
                  }
                >
                  <SelectTrigger id={`ai-model-${provider}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {providerModule.models.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.label} (${m.inputUSDPerMTok} in, ${m.outputUSDPerMTok} out per 1M tokens)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor={`ai-key-${provider}`} className="text-xs">
                  API key
                </Label>
                <div className="flex gap-2">
                  <Input
                    id={`ai-key-${provider}`}
                    type="password"
                    value={pendingKeys[provider]}
                    onChange={(e) => setPendingKeys((p) => ({ ...p, [provider]: e.target.value }))}
                    placeholder={
                      provider === 'anthropic'
                        ? 'sk-ant-…'
                        : provider === 'openai'
                          ? 'sk-…'
                          : 'sk-or-…'
                    }
                  />
                  <Button
                    variant="outline"
                    className="h-9"
                    aria-label={`Save ${PROVIDER_LABELS[provider]} key`}
                    onClick={() => void saveKey(provider)}
                  >
                    Save key
                  </Button>
                </div>
              </div>
            )}
            {keyStatus[provider] && (
              <p
                role={keyStatus[provider].kind === 'error' ? 'alert' : 'status'}
                className={
                  keyStatus[provider].kind === 'error'
                    ? 'text-sp-11 text-destructive'
                    : keyStatus[provider].kind === 'success'
                      ? 'text-sp-11 text-success'
                      : 'text-sp-11 text-muted-foreground'
                }
              >
                {keyStatus[provider].message}
              </p>
            )}
          </div>
        );
      })}

      {/* Local OpenAI-compatible provider: base URL and model, no API key. */}
      <div className="sp-floater space-y-3 rounded-sp-card p-3">
        <h3 className="text-sm font-medium">{PROVIDER_LABELS['openai-compatible']}</h3>
        <div className="space-y-1">
          <Label htmlFor="ai-local-baseurl" className="text-xs">
            Base URL
          </Label>
          <Input
            id="ai-local-baseurl"
            value={localBaseUrl}
            onChange={(e) => setLocalBaseUrl(e.target.value)}
            placeholder="http://localhost:11434"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ai-local-model" className="text-xs">
            Model
          </Label>
          <Input
            id="ai-local-model"
            value={localModel}
            onChange={(e) => setLocalModel(e.target.value)}
            placeholder="llama3.1"
          />
        </div>
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" onClick={saveLocal} disabled={!url || !model}>
            Save local provider
          </Button>
          <p role="status" className="text-sp-11 text-muted-foreground">
            {localSaved ? 'Saved' : ''}
          </p>
        </div>
      </div>

      <section className="space-y-2" aria-labelledby={`${idBase}-history`}>
        <h3 id={`${idBase}-history`} className="text-sm font-medium">
          Conversation history
        </h3>
        <InlineConfirm
          open={confirming === 'conversations'}
          onOpenChange={() => setConfirming(null)}
          title="Delete all AI assistant conversations?"
          description="This cannot be undone."
          confirmText="Delete conversations"
          variant="destructive"
          onConfirm={clearAll}
        />
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={exportAll}>
            Export conversations
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConfirming('conversations')}>
            Delete all conversations
          </Button>
          <HelpTip label="Conversation history">
            Conversations are encrypted on this device. The export is a JSON file.
          </HelpTip>
        </div>
        <p className="text-xs text-muted-foreground">
          The export removes only the secrets Restura recognizes. Check the file before you share
          it.
        </p>
      </section>
    </div>
  );
}

/** Says when the assistant uses an AI Lab provider, with a way back to these settings. */
function SharedProviderNotice() {
  const shared = useAiChatStore((s) => s.sharedProvider);
  const setSharedProvider = useAiChatStore((s) => s.setSharedProvider);
  if (!shared) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-3 rounded-sp-card bg-sp-surface-lo p-3 text-sp-12"
    >
      <span>
        The assistant uses {shared.label} ({shared.model}) from AI Lab. The settings below apply
        when you switch back.
      </span>
      <Button size="sm" variant="outline" onClick={() => setSharedProvider(null)}>
        Use these settings
      </Button>
    </div>
  );
}
