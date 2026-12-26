import type { ModelCapabilities } from '@shared/agent-lab';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  capabilitiesForDesktopModel,
  normalizeDesktopCapabilities,
} from '../lib/agentModelCapabilities';
import type { AiLabProviderConfig } from '../types';
import { FieldLabel } from './FieldLabel';
import { ShowMore, useShowMore } from './ShowMore';

const BOOLEAN_CAPABILITIES: Array<{
  key: keyof Pick<ModelCapabilities, 'toolCalling' | 'parallelToolCalls'>;
  label: string;
}> = [
  { key: 'toolCalling', label: 'Tool calling' },
  { key: 'parallelToolCalls', label: 'Parallel tool calls' },
];

interface CapabilityEdit {
  model: string;
  draft: ModelCapabilities;
  assertionConfirmed: boolean;
}

export function CapabilityOverrides({
  config,
  onUpdateProvider,
}: {
  config: AiLabProviderConfig;
  onUpdateProvider: (id: string, patch: Partial<AiLabProviderConfig>) => void;
}) {
  const [capabilityEditing, setCapabilityEditing] = useState<CapabilityEdit | null>(null);
  const [costAssertionConfirmed, setCostAssertionConfirmed] = useState(false);
  const [costEditing, setCostEditing] = useState(false);
  const models = useShowMore(config.models, 10);

  const startCapabilityEdit = (model: string) => {
    const resolved = capabilitiesForDesktopModel(config, model).capabilities;
    setCapabilityEditing({
      model,
      draft: {
        ...resolved,
        inputModalities: [...resolved.inputModalities],
        outputModalities: [...resolved.outputModalities],
        serverTools: [...resolved.serverTools],
      },
      assertionConfirmed: false,
    });
  };

  const saveCapabilityOverride = () => {
    if (!capabilityEditing?.assertionConfirmed) return;
    onUpdateProvider(config.id, {
      capabilityOverrides: {
        ...config.capabilityOverrides,
        [capabilityEditing.model]: normalizeDesktopCapabilities(capabilityEditing.draft),
      },
    });
    setCapabilityEditing(null);
  };

  const resetCapabilityOverride = (model: string) => {
    const next = { ...config.capabilityOverrides };
    delete next[model];
    onUpdateProvider(config.id, {
      capabilityOverrides: Object.keys(next).length ? next : undefined,
    });
    setCapabilityEditing(null);
  };

  const setCapabilityBoolean = (
    key: (typeof BOOLEAN_CAPABILITIES)[number]['key'],
    checked: boolean
  ) =>
    setCapabilityEditing((current) => {
      if (!current) return current;
      return {
        ...current,
        draft: {
          ...current.draft,
          [key]: checked,
          ...(key === 'toolCalling' && !checked ? { parallelToolCalls: false } : {}),
        },
      };
    });

  const free = config.costPolicy === 'local-zero';
  if (!config.isLocal && config.models.length === 0) return null;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer px-2.5 py-1 text-sp-muted">Cost and capabilities</summary>
      <div className="mt-2 space-y-4 px-2.5">
        {config.isLocal && (
          <div>
            <div className="flex items-center gap-2">
              <span className="sp-label">Cost</span>
              <span className="mr-auto text-sp-text">{free ? 'Free' : 'Unknown'}</span>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Change cost"
                aria-expanded={costEditing}
                onClick={() => {
                  setCostEditing((current) => !current);
                  setCostAssertionConfirmed(false);
                }}
              >
                Change
              </Button>
            </div>
            {costEditing && (
              <div className="mt-1 space-y-2">
                <label
                  htmlFor={`cost-${config.id}-local-zero`}
                  className="flex items-start gap-2 text-sp-text"
                >
                  <Checkbox
                    id={`cost-${config.id}-local-zero`}
                    checked={costAssertionConfirmed}
                    onCheckedChange={(checked) => setCostAssertionConfirmed(checked === true)}
                  />
                  I confirm this provider runs locally and charges nothing
                </label>
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!costAssertionConfirmed}
                    onClick={() => {
                      onUpdateProvider(config.id, { costPolicy: 'local-zero' });
                      setCostEditing(false);
                    }}
                  >
                    Mark as free
                  </Button>
                  {free && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onUpdateProvider(config.id, { costPolicy: 'unknown' });
                        setCostEditing(false);
                      }}
                    >
                      Reset to unknown
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => setCostEditing(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {config.models.length > 0 && (
          <div>
            <FieldLabel help="Restura uses only what the provider reports about a model. Change it when you know the model can do more.">
              Model capabilities
            </FieldLabel>
            {models.shown.map((model) => {
              const changed = config.capabilityOverrides?.[model] !== undefined;
              const editorOpen = capabilityEditing?.model === model;
              return (
                <div key={model}>
                  <div className="flex items-center gap-2">
                    <span className="mr-auto min-w-0 truncate text-sp-text" title={model}>
                      {config.modelDetails?.[model]?.label ?? model}
                    </span>
                    {changed && <span className="shrink-0 text-sp-muted">Changed</span>}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Change ${model} capabilities`}
                      aria-expanded={editorOpen}
                      onClick={() =>
                        editorOpen ? setCapabilityEditing(null) : startCapabilityEdit(model)
                      }
                    >
                      Change
                    </Button>
                  </div>

                  {editorOpen && capabilityEditing && (
                    <div className="mt-1 mb-3 space-y-3">
                      {BOOLEAN_CAPABILITIES.map(({ key, label }) => {
                        const id = `cap-${config.id}-${model}-${key}`;
                        return (
                          <label
                            key={key}
                            htmlFor={id}
                            className="flex items-center gap-2 text-sp-text"
                          >
                            <Checkbox
                              id={id}
                              checked={capabilityEditing.draft[key]}
                              disabled={
                                key === 'parallelToolCalls' && !capabilityEditing.draft.toolCalling
                              }
                              onCheckedChange={(value) => setCapabilityBoolean(key, value === true)}
                            />
                            {label}
                          </label>
                        );
                      })}
                      <label
                        htmlFor={`cap-${config.id}-${model}-assertion`}
                        className="flex items-start gap-2 text-sp-text"
                      >
                        <Checkbox
                          id={`cap-${config.id}-${model}-assertion`}
                          checked={capabilityEditing.assertionConfirmed}
                          onCheckedChange={(checked) =>
                            setCapabilityEditing((current) =>
                              current
                                ? { ...current, assertionConfirmed: checked === true }
                                : current
                            )
                          }
                        />
                        I confirm this model supports these capabilities
                      </label>
                      <div className="flex flex-wrap gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!capabilityEditing.assertionConfirmed}
                          onClick={saveCapabilityOverride}
                        >
                          Save capabilities
                        </Button>
                        {changed && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => resetCapabilityOverride(model)}
                          >
                            Reset to reported
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setCapabilityEditing(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            <ShowMore hidden={models.hidden} onClick={models.showMore} />
          </div>
        )}
      </div>
    </details>
  );
}
