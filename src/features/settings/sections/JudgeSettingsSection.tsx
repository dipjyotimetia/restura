import { isLocalProvider, type Provider } from '@shared/protocol/ai/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Segmented, TextField, ToggleField } from '@/components/ui/spatial';
import { getElectronAPI } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import { DEFAULT_JUDGE_SETTINGS } from '@/types';
import { FieldGroup, FieldRow, FieldWarning } from '../components/SettingsSectionPrimitives';

const JUDGE_PROVIDERS: ReadonlyArray<{ value: Provider; label: string }> = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'ollama', label: 'Ollama' },
  { value: 'openai-compatible', label: 'Compatible' },
];

export function JudgeSettingsSection() {
  const judge = useSettingsStore((state) => state.settings.judge) ?? DEFAULT_JUDGE_SETTINGS;
  const updateJudge = useSettingsStore((state) => state.updateJudge);
  const isLocal = isLocalProvider(judge.provider);
  const [pendingKey, setPendingKey] = useState('');
  const saveJudgeKey = async () => {
    const value = pendingKey.trim();
    if (!value) return;
    const api = getElectronAPI()?.secrets;
    if (!api) return;
    const result = await api.store({ scope: 'ai:judge', value, label: 'judge key' });
    if (!result.ok) {
      toast.error(`Failed to store key: ${result.error}`);
      return;
    }
    updateJudge({ apiKeyHandleId: result.id });
    setPendingKey('');
    toast.success('Judge API key stored');
  };
  const clearJudgeKey = async () => {
    const api = getElectronAPI()?.secrets;
    if (judge.apiKeyHandleId && api) await api.delete(judge.apiKeyHandleId);
    updateJudge({ apiKeyHandleId: undefined });
  };

  return (
    <FieldGroup
      label="Semantic assertions (rs.judge)"
      help="Test scripts can check what a response means with rs.judge(output, { rubric }). It uses its own provider and key, separate from the assistant and AI Lab."
    >
      <FieldRow
        label="Enable LLM judge"
        control={
          <ToggleField
            checked={judge.enabled}
            onChange={(value) => updateJudge({ enabled: value })}
            ariaLabel="Enable LLM judge"
          />
        }
      />
      {judge.enabled && (
        <>
          <FieldRow
            stacked
            label="Judge provider"
            control={
              <Segmented<Provider>
                value={judge.provider}
                onChange={(value) => updateJudge({ provider: value })}
                options={JUDGE_PROVIDERS}
                ariaLabel="Judge provider"
              />
            }
          />
          <FieldRow
            label="Judge model"
            control={
              <TextField
                mono
                aria-label="Judge model"
                placeholder="gpt-6-luna"
                value={judge.model}
                onChange={(event) => updateJudge({ model: event.target.value })}
                className="w-[260px]"
              />
            }
          />
          {isLocal && (
            <FieldRow
              label="Base URL"
              control={
                <TextField
                  mono
                  aria-label="Judge base URL"
                  placeholder="http://localhost:11434"
                  value={judge.baseUrl ?? ''}
                  onChange={(event) => updateJudge({ baseUrl: event.target.value })}
                  className="w-[260px]"
                />
              }
            />
          )}
          <FieldRow
            label={isLocal ? 'API key (optional)' : 'API key'}
            help="Stored in your system keychain."
            control={
              judge.apiKeyHandleId ? (
                <div className="flex items-center gap-2">
                  <span className="text-sp-12 text-sp-muted">Saved</span>
                  <Button variant="outline" onClick={() => void clearJudgeKey()}>
                    Delete key
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <TextField
                    type="password"
                    mono
                    aria-label="Judge API key"
                    placeholder="sk-…"
                    value={pendingKey}
                    onChange={(event) => setPendingKey(event.target.value)}
                    className="w-[200px]"
                  />
                  <Button
                    variant="outline"
                    disabled={!pendingKey.trim()}
                    onClick={() => void saveJudgeKey()}
                  >
                    Save key
                  </Button>
                </div>
              )
            }
          />
          <FieldRow
            label="Redact before judging"
            {...(judge.redactBeforeJudge
              ? {
                  help: 'Removes text that looks like a secret before a response is sent to the judge. A local Ollama judge keeps responses on this machine.',
                }
              : {
                  note: (
                    <FieldWarning>
                      Responses are sent to the judge with any tokens and credentials in them.
                    </FieldWarning>
                  ),
                })}
            control={
              <ToggleField
                checked={judge.redactBeforeJudge}
                onChange={(value) => updateJudge({ redactBeforeJudge: value })}
                ariaLabel="Redact before judging"
              />
            }
          />
        </>
      )}
    </FieldGroup>
  );
}
