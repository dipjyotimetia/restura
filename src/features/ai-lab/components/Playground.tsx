import { clampOutputTokens, MAX_PER_CALL_OUTPUT_TOKENS } from '@shared/agent-lab';
import type { ChatAttachment } from '@shared/protocol/ai/types';
import { Check, Copy, Maximize2, Minimize2, Play, Save, Sparkles, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Floater, Stat } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { formatLongTimestamp } from '@/lib/shared/console-format';
import { isKeyPress } from '@/lib/shared/ime';
import { useCmdEnterRun } from '../hooks/useCmdEnterRun';
import { useModelSelection } from '../hooks/useModelSelection';
import { usePlaygroundStreams } from '../hooks/usePlaygroundStreams';
import { capabilitiesForDesktopModel } from '../lib/agentModelCapabilities';
import { parseToolsJson } from '../lib/evalTools';
import { parseResponseSchema } from '../lib/generationOptions';
import { type LlmChatMessage, specFor } from '../lib/llmClient';
import { toggleSetKey } from '../lib/modelOptions';
import { followUpMessages, openingMessages, parseTemperature } from '../lib/playgroundConversation';
import { plural } from '../lib/plural';
import { extractVars, renderTemplate } from '../lib/promptTemplate';
import { useAiLabStore } from '../store/useAiLabStore';
import { useAiLabUiStore } from '../store/useAiLabUiStore';
import { CompletionBadges } from './CompletionBadges';
import { EmptyState } from './EmptyState';
import { GenerationOptions } from './GenerationOptions';
import { ModelChecklist } from './ModelChecklist';
import {
  AttachmentPicker,
  CellThread,
  FollowUpComposer,
  SamplingAndTools,
  toolCallText,
} from './PlaygroundExtras';
import { StatusChip } from './StatusChip';

/** The vars textarea: a JSON object whose values are the placeholder strings. */
const PromptVarsSchema = z.record(z.string(), z.string());

export function Playground() {
  const providers = useAiLabStore((s) => s.providers);
  const upsertDataset = useAiLabStore((s) => s.upsertDataset);
  const recordRecentModels = useAiLabStore((s) => s.recordRecentModels);
  // Prompt/model config lives in the session UI store so switching sub-tabs
  // (which unmounts this component) doesn't wipe the composition. Streaming
  // results stay component-local: their streams are cancelled on unmount
  // anyway, and resurrecting half-streamed cells would read as live.
  const draft = useAiLabUiStore((s) => s.playgroundDraft);
  const patchDraft = useAiLabUiStore((s) => s.patchPlaygroundDraft);
  const openDataset = useAiLabUiStore((s) => s.openDataset);
  const setTab = useAiLabUiStore((s) => s.setTab);

  const { cells, activeCount, start: startStreams, stop } = usePlaygroundStreams();
  /** Per model: the messages its current answer was asked with. */
  const [threads, setThreads] = useState<Record<string, LlmChatMessage[]>>({});
  /** Files for the opening turn; component state, so large files are never persisted. */
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');

  const onSelectionChange = useCallback(
    (sel: string[]) => patchDraft({ selected: sel }),
    [patchDraft]
  );
  const { modelOptions, checklistEntries, selectedSet, toggle, setSelected } = useModelSelection(
    providers,
    draft.selected,
    onSelectionChange
  );

  const promptVars = useMemo(
    () => extractVars(`${draft.system}\n${draft.user}`),
    [draft.system, draft.user]
  );

  // Parse the vars JSON once for both the inline error banner and run/save —
  // a typo used to silently render every {{placeholder}} empty.
  const parsedVars = useMemo((): { vars: Record<string, string>; error: string | null } => {
    const text = draft.varsText.trim();
    if (!text) return { vars: {}, error: null };
    try {
      const parsed = PromptVarsSchema.safeParse(JSON.parse(text));
      if (!parsed.success) {
        return { vars: {}, error: 'Variables must be a JSON object of string values.' };
      }
      return { vars: parsed.data, error: null };
    } catch (e) {
      return { vars: {}, error: e instanceof Error ? e.message : String(e) };
    }
  }, [draft.varsText]);
  const varsError = promptVars.length > 0 ? parsedVars.error : null;

  const responseSchema = useMemo(
    () => parseResponseSchema(draft.responseSchemaText ?? ''),
    [draft.responseSchemaText]
  );

  const maxTokens = useMemo(() => {
    const n = Number(draft.maxTokensText);
    return Number.isFinite(n) && n > 0
      ? Math.min(Math.floor(n), MAX_PER_CALL_OUTPUT_TOKENS)
      : undefined;
  }, [draft.maxTokensText]);

  // Finished outputs as dataset cases. The save dialog gates on this being
  // non-empty and blocks any state change while open, so saveAsCases can use
  // it unguarded.
  const finishedCases = useMemo(
    () =>
      modelOptions
        .filter((m) => cells[m.key] && cells[m.key]!.status === 'done' && cells[m.key]!.text)
        .map((m, i) => ({
          id: `${Date.now()}-${i}`,
          vars: parsedVars.vars,
          reference: cells[m.key]!.text,
        })),
    [modelOptions, cells, parsedVars.vars]
  );

  /** Save the current vars + each finished model output as cases in a new dataset. */
  const saveAsCases = () => {
    const name = saveName.trim() || 'From Playground';
    const id = upsertDataset({ name, cases: finishedCases });
    setSaveOpen(false);
    toast.success(`Saved ${plural(finishedCases.length, 'case')} to “${name}”`, {
      action: { label: 'Open dataset', onClick: () => openDataset(id) },
    });
  };

  const openSaveDialog = () => {
    if (finishedCases.length === 0) {
      toast.error('No finished outputs to save.');
      return;
    }
    // Unique-enough default so repeated saves don't pile up identical names.
    setSaveName(`Playground ${formatLongTimestamp(Date.now())}`);
    setSaveOpen(true);
  };

  const temperature = useMemo(
    () => parseTemperature(draft.temperatureText ?? ''),
    [draft.temperatureText]
  );
  const tools = useMemo(() => {
    const text = draft.toolsText ?? '';
    if (!text.trim()) return { tools: undefined, error: null };
    const parsed = parseToolsJson(text);
    return parsed.ok
      ? { tools: parsed.tools, error: null }
      : { tools: undefined, error: parsed.error };
  }, [draft.toolsText]);

  const specFrom = (m: (typeof modelOptions)[number], messages: LlmChatMessage[]) =>
    specFor(m.cfg, m.model, messages, {
      ...(maxTokens
        ? {
            maxOutputTokens: clampOutputTokens(
              maxTokens,
              capabilitiesForDesktopModel(m.cfg, m.model).capabilities.maxOutputTokens
            ),
          }
        : {}),
      ...(draft.sendUnredactedToCloud ? { sendUnredactedToCloud: true } : {}),
      ...(draft.effort ? { effort: draft.effort } : {}),
      ...(responseSchema.schema ? { responseSchema: responseSchema.schema } : {}),
      ...(temperature.value !== undefined ? { temperature: temperature.value } : {}),
      ...(tools.tools?.length ? { tools: tools.tools } : {}),
    });

  const runThreads = (next: Record<string, LlmChatMessage[]>) => {
    const chosen = modelOptions.filter((m) => next[m.key]);
    if (chosen.length === 0) return;
    setThreads(next);
    setExpanded(new Set());
    void startStreams(
      chosen.map((m) => ({ key: m.key, cfg: m.cfg, spec: specFrom(m, next[m.key] ?? []) }))
    );
  };

  const run = () => {
    const { vars } = parsedVars;
    const sys = renderTemplate(draft.system, vars).trim();
    const usr = renderTemplate(draft.user, vars);
    const chosen = modelOptions.filter((m) => selectedSet.has(m.key));
    if (chosen.length === 0) return;
    recordRecentModels(chosen.map((model) => model.key));
    const opening = openingMessages(sys, usr, attachments);
    runThreads(Object.fromEntries(chosen.map((m) => [m.key, opening])));
  };

  /** Continue every model that answered, each with its own earlier turns. */
  const followUp = (text: string, files: ChatAttachment[]) => {
    const next: Record<string, LlmChatMessage[]> = {};
    for (const [key, history] of Object.entries(threads)) {
      const cell = cells[key];
      if (cell?.status !== 'done') continue;
      next[key] = followUpMessages(
        history,
        {
          text: cell.text,
          ...(cell.toolCalls ? { toolCalls: cell.toolCalls } : {}),
          ...(cell.reasoning ? { reasoning: cell.reasoning } : {}),
        },
        text,
        files
      );
    }
    runThreads(next);
  };
  const answered = Object.entries(cells).filter(([key, c]) => c.status === 'done' && threads[key]);
  const toolCallers = answered.filter(([, c]) => (c.toolCalls?.length ?? 0) > 0).length;

  const canRun =
    selectedSet.size > 0 &&
    activeCount === 0 &&
    !responseSchema.error &&
    !temperature.error &&
    !tools.error;

  useCmdEnterRun(() => {
    if (canRun) run();
  });

  const copyCell = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
  };
  useEffect(() => {
    if (copiedKey === null) return;
    // 2000ms matches the copy-feedback convention elsewhere in the app.
    const timer = setTimeout(() => setCopiedKey(null), 2000);
    return () => clearTimeout(timer);
  }, [copiedKey]);

  const toggleExpanded = (key: string) => setExpanded((prev) => toggleSetKey(prev, key));

  const hasResults = Object.keys(cells).length > 0;

  return (
    <>
      <ResizableLayout defaultSplit={32} minSplit={22} maxSplit={55} gutter>
        {/* Config pane — readable measure; scrolls independently. */}
        <Floater className="relative mr-3 min-h-0 flex-1 overflow-auto p-4">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="playground-system" className="sp-label">
                System
              </Label>
              <Textarea
                id="playground-system"
                value={draft.system}
                onChange={(e) => patchDraft({ system: e.target.value })}
                rows={3}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="playground-user" className="sp-label">
                User prompt
              </Label>
              <Textarea
                id="playground-user"
                value={draft.user}
                onChange={(e) => patchDraft({ user: e.target.value })}
                rows={5}
              />
              <AttachmentPicker attachments={attachments} onChange={setAttachments} />
            </div>
            {promptVars.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="playground-vars" className="sp-label">
                  Variables ({promptVars.join(', ')})
                </Label>
                <Textarea
                  id="playground-vars"
                  value={draft.varsText}
                  onChange={(e) => patchDraft({ varsText: e.target.value })}
                  rows={4}
                  className="font-mono text-sp-13"
                  aria-invalid={!!varsError}
                />
                {varsError && (
                  <p className="text-sp-11 text-destructive">
                    Invalid JSON — placeholders will render empty: {varsError}
                  </p>
                )}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="playground-max-tokens" className="sp-label">
                Max output tokens (optional)
              </Label>
              <Input
                id="playground-max-tokens"
                type="number"
                min={1}
                max={MAX_PER_CALL_OUTPUT_TOKENS}
                className="w-40"
                placeholder="provider default"
                value={draft.maxTokensText}
                onChange={(e) => patchDraft({ maxTokensText: e.target.value })}
              />
            </div>
            <GenerationOptions
              idPrefix="playground"
              effort={draft.effort ?? ''}
              onEffortChange={(effort) => patchDraft({ effort })}
              schemaText={draft.responseSchemaText ?? ''}
              onSchemaTextChange={(responseSchemaText) => patchDraft({ responseSchemaText })}
              schemaError={responseSchema.error}
            />
            <SamplingAndTools
              temperatureText={draft.temperatureText ?? ''}
              onTemperatureText={(temperatureText) => patchDraft({ temperatureText })}
              temperatureError={temperature.error}
              toolsText={draft.toolsText ?? ''}
              onToolsText={(toolsText) => patchDraft({ toolsText })}
              toolsError={tools.error}
            />
            <div className="flex items-start gap-2">
              <Checkbox
                id="playground-send-unredacted"
                className="mt-px"
                data-testid="playground-send-unredacted"
                checked={draft.sendUnredactedToCloud === true}
                onCheckedChange={(checked) =>
                  patchDraft({ sendUnredactedToCloud: checked === true })
                }
              />
              <div className="space-y-0.5">
                <Label
                  htmlFor="playground-send-unredacted"
                  className="block leading-4 text-sp-12 text-sp-text"
                >
                  Send unredacted to cloud providers
                </Label>
                <p className="text-sp-11 text-sp-dim">
                  Off by default and not saved: calls are refused if the prompt contains a secret.
                  Providers on this machine or your LAN are not checked; a local-kind provider at a
                  public host is.
                </p>
              </div>
            </div>
            <div className="space-y-1.5">
              <span className="sp-label">Models</span>
              <ModelChecklist
                models={checklistEntries}
                selected={selectedSet}
                onToggle={toggle}
                onChangeSelected={setSelected}
                emptyText="No models are ready yet. Connect a provider to populate the catalog."
                emptyAction={
                  <Button variant="outline" size="sm" onClick={() => setTab('providers')}>
                    Open Models
                  </Button>
                }
              />
            </div>
            {activeCount > 0 ? (
              <Button variant="destructive" size="cta" onClick={stop} className="w-full">
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            ) : (
              <Button
                variant="cta"
                size="cta"
                onClick={run}
                disabled={!canRun}
                className="w-full"
                title="Cmd/Ctrl+Enter"
              >
                <Play className="h-3.5 w-3.5" /> Run on {plural(selectedSet.size, 'model')}
              </Button>
            )}
            {hasResults && activeCount === 0 && (
              <Button variant="outline" size="sm" onClick={openSaveDialog} className="w-full">
                <Save className="h-3.5 w-3.5" /> Save outputs as dataset
              </Button>
            )}
          </div>
        </Floater>

        {/* Results pane — fills the window. */}
        <Floater className="relative min-h-0 flex-1 overflow-auto p-4">
          {hasResults ? (
            <div>
              <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
                {modelOptions
                  .filter((m) => cells[m.key])
                  .map((m) => {
                    const cell = cells[m.key]!;
                    const isExpanded = expanded.has(m.key);
                    return (
                      <Floater
                        key={m.key}
                        radius="panel"
                        elevation="float"
                        className="flex flex-col p-3"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="truncate text-sp-12 font-medium text-sp-text">
                            {m.label}
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            <CompletionBadges
                              stopReason={cell.stopReason}
                              cacheReadTokens={cell.cacheReadTokens}
                            />
                            <StatusChip state={cell.status} />
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="Copy output"
                              title="Copy output"
                              disabled={!cell.text}
                              onClick={() => void copyCell(m.key, cell.text)}
                            >
                              {copiedKey === m.key ? (
                                <Check className="h-3.5 w-3.5 text-success" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={isExpanded ? 'Collapse output' : 'Expand output'}
                              title={isExpanded ? 'Collapse output' : 'Expand output'}
                              onClick={() => toggleExpanded(m.key)}
                            >
                              {isExpanded ? (
                                <Minimize2 className="h-3.5 w-3.5" />
                              ) : (
                                <Maximize2 className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          </span>
                        </div>
                        <CellThread messages={threads[m.key] ?? []} />
                        <div
                          className={`min-h-[6rem] overflow-auto whitespace-pre-wrap text-sp-13 text-sp-text ${
                            isExpanded ? '' : 'max-h-80'
                          }`}
                        >
                          {cell.text}
                          {cell.error ? (
                            <span className="block text-destructive [&:not(:first-child)]:mt-2">
                              {cell.error}
                            </span>
                          ) : null}
                          {cell.toolCalls?.length ? (
                            <span className="mt-2 block font-mono text-sp-11 text-sp-muted">
                              {toolCallText(cell)}
                            </span>
                          ) : null}
                        </div>
                        {cell.completionTokens !== undefined && (
                          <div className="mt-3 flex gap-6 border-t border-sp-line pt-2.5">
                            <Stat
                              label="Tokens"
                              value={`${cell.promptTokens}+${cell.completionTokens}`}
                            />
                            <Stat
                              label="Cost"
                              value={
                                cell.cost == null
                                  ? 'unknown'
                                  : cell.cost === 0
                                    ? 'free'
                                    : `$${cell.cost.toFixed(5)}`
                              }
                            />
                          </div>
                        )}
                      </Floater>
                    );
                  })}
              </div>
              {activeCount === 0 && answered.length > 0 && (
                <FollowUpComposer
                  toolCallers={toolCallers}
                  modelCount={answered.length}
                  onSend={followUp}
                />
              )}
            </div>
          ) : (
            <EmptyState
              fill
              icon={Sparkles}
              message="Compose a prompt, pick one or more models, and run to compare their outputs side by side."
            />
          )}
        </Floater>
      </ResizableLayout>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader icon={Save}>
            <DialogTitle>Save outputs as dataset</DialogTitle>
            <DialogDescription>
              The current variables plus each finished model output become cases (output as the
              reference) in a new dataset.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="playground-save-name" className="sp-label">
              Dataset name
            </Label>
            <Input
              id="playground-save-name"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              onKeyDown={(e) => {
                if (isKeyPress(e, 'Enter')) saveAsCases();
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveAsCases}>
              Save dataset
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
